"""Background worker: document ingestion, brief agent steps, demo-data retention.

Jobs live in Postgres rows (no separate queue). A job is claimed with
`FOR UPDATE SKIP LOCKED` plus a lease (`locked_until`), so several API replicas
can run workers safely, and a job held by a crashed process is picked up again
when its lease expires.
"""

import logging
import shutil
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import delete, select, text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import SessionLocal
from app.models import Chunk, Document, User
from app.services import agent, enrich, ingest
from app.services.embeddings import get_embedder
from app.services.llm import LLMError, get_llm

log = logging.getLogger(__name__)
MAX_ATTEMPTS = 3
LEASE = "interval '5 minutes'"

_CLAIM_DOC = text(f"""
UPDATE documents
SET locked_until = now() + {LEASE},
    attempts = attempts + 1,
    status = CASE WHEN status = 'queued' THEN 'processing' ELSE status END
WHERE id = (
    SELECT id FROM documents
    WHERE (status IN ('queued', 'processing') OR (status = 'ready' AND insights_status = 'pending'))
      AND (locked_until IS NULL OR locked_until < now())
    ORDER BY created_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1
)
RETURNING id
""")  # noqa: S608 (constant interpolation, no user input)

_CLAIM_BRIEF = text(f"""
UPDATE briefs SET locked_until = now() + {LEASE}
WHERE id = (
    SELECT id FROM briefs
    WHERE status IN ('planning', 'researching')
      AND (locked_until IS NULL OR locked_until < now())
    ORDER BY updated_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1
)
RETURNING id
""")  # noqa: S608


def storage_root() -> Path:
    return get_settings().storage_dir


def file_path(doc: Document) -> Path:
    return storage_root() / doc.storage_path


def claim(db: Session, stmt) -> uuid.UUID | None:
    row = db.execute(stmt).first()
    db.commit()
    return row[0] if row else None


def process_document(db: Session, doc_id: uuid.UUID) -> None:
    doc = db.get(Document, doc_id)
    if doc is None:
        return
    if doc.status != "ready":
        _ingest(db, doc)
    if doc.status == "ready" and doc.insights_status == "pending":
        _enrich(db, doc)
    if doc.status in ("ready", "failed"):
        doc.locked_until = None  # otherwise keep the backoff lease set by _ingest
    db.commit()


def _ingest(db: Session, doc: Document) -> None:
    if doc.attempts > MAX_ATTEMPTS:
        doc.status, doc.error = "failed", "Processing failed repeatedly."
        return
    try:
        content = file_path(doc).read_bytes()
        sections, pages = ingest.extract(content, doc.mime)
        drafts = ingest.chunk_sections(sections)
        if not drafts:
            raise ingest.InvalidFile("No readable text found. Scanned PDFs need OCR, which isn't supported yet.")
        vectors = get_embedder().embed(
            [f"{doc.title}. {d.heading or ''}\n{d.text}" for d in drafts]
        )
    except ingest.InvalidFile as e:  # permanent: don't retry
        doc.status, doc.error = "failed", str(e)
        return
    except Exception:
        log.exception("ingest failed for %s (attempt %s)", doc.id, doc.attempts)
        db.rollback()
        doc.locked_until = datetime.now(UTC) + timedelta(seconds=30 * doc.attempts)  # retry with backoff
        return

    # Idempotent: a retry after a partial run replaces any earlier chunks.
    db.execute(delete(Chunk).where(Chunk.document_id == doc.id))
    db.add_all(
        Chunk(document_id=doc.id, user_id=doc.user_id, ordinal=i, page=d.page, heading=d.heading,
              text=d.text, embedding=v)
        for i, (d, v) in enumerate(zip(drafts, vectors, strict=True))
    )
    doc.status, doc.error, doc.attempts = "ready", None, 0
    doc.page_count = pages
    doc.chunk_count = len(drafts)
    doc.char_count = sum(len(d.text) for d in drafts)
    doc.processed_at = datetime.now(UTC)
    if get_llm() is None:
        doc.insights_status = "skipped"
    db.commit()


def _enrich(db: Session, doc: Document) -> None:
    llm = get_llm()
    if llm is None:
        doc.insights_status = "skipped"
        return
    if doc.attempts > MAX_ATTEMPTS:
        doc.insights_status = "failed"
        return
    full_text = "\n\n".join(
        db.scalars(select(Chunk.text).where(Chunk.document_id == doc.id).order_by(Chunk.ordinal))
    )
    try:
        doc.insights = enrich.enrich(llm, doc.title, full_text)
        doc.insights_status = "done"
        doc.attempts = 0
    except LLMError as e:
        log.warning("enrichment failed for %s: %s", doc.id, e)
        if doc.attempts >= MAX_ATTEMPTS:
            doc.insights_status = "failed"


def cleanup_demo_users(db: Session) -> int:
    """Retention policy: demo workspaces are deleted after DEMO_TTL_HOURS."""
    cutoff = datetime.now(UTC) - timedelta(hours=get_settings().demo_ttl_hours)
    ids = list(db.scalars(select(User.id).where(User.is_demo, User.created_at < cutoff)))
    for uid in ids:
        delete_user_files(uid)
    if ids:
        db.execute(delete(User).where(User.id.in_(ids)))
        db.commit()
    return len(ids)


def delete_user_files(user_id: uuid.UUID) -> None:
    shutil.rmtree(storage_root() / str(user_id), ignore_errors=True)


def tick() -> bool:
    """Do one job if any is available. Returns True if work was done."""
    with SessionLocal() as db:
        if doc_id := claim(db, _CLAIM_DOC):
            process_document(db, doc_id)
            return True
        if brief_id := claim(db, _CLAIM_BRIEF):
            agent.advance(db, brief_id)
            return True
    return False


def run_until_idle(max_jobs: int = 200) -> int:
    """Synchronously drain the queue (used by tests and the seed script)."""
    n = 0
    while n < max_jobs and tick():
        n += 1
    return n


class Worker(threading.Thread):
    def __init__(self) -> None:
        super().__init__(daemon=True, name="recall-worker")
        self._stop = threading.Event()
        self._last_cleanup = 0.0

    def run(self) -> None:
        log.info("worker started")
        while not self._stop.is_set():
            try:
                busy = tick()
                if time.monotonic() - self._last_cleanup > 600:
                    with SessionLocal() as db:
                        cleanup_demo_users(db)
                    self._last_cleanup = time.monotonic()
            except Exception:
                log.exception("worker tick failed")
                busy = False
            if not busy:
                self._stop.wait(1.0)

    def stop(self) -> None:
        self._stop.set()
