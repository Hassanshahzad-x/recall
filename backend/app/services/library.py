"""Document library operations shared by the upload API and demo seeding."""

import hashlib
import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import Document, User
from app.services import ingest
from app.services.worker import storage_root

SAMPLE_DIR = Path(__file__).resolve().parent.parent / "sample_docs"


def create_document(db: Session, user: User, filename: str, content: bytes) -> tuple[Document, bool]:
    """Validate and store a file, queue it for ingestion. Returns (document, created).

    Idempotent per user: re-uploading identical bytes returns the existing document.
    Raises ingest.InvalidFile for rejected uploads.
    """
    max_bytes = get_settings().max_upload_mb * 1024 * 1024
    if len(content) > max_bytes:
        raise ingest.InvalidFile(f"File is larger than {get_settings().max_upload_mb} MB.")
    mime = ingest.detect_mime(filename, content)
    sha = hashlib.sha256(content).hexdigest()
    existing = db.scalar(select(Document).where(Document.user_id == user.id, Document.sha256 == sha))
    if existing:
        return existing, False

    doc_id = uuid.uuid4()
    ext = Path(filename).suffix.lower()
    # The stored path is built from ids only; the client filename never touches the filesystem.
    rel = Path(str(user.id)) / f"{doc_id}{ext}"
    dest = storage_root() / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(content)

    doc = Document(
        id=doc_id,
        user_id=user.id,
        title=ingest.title_from_filename(filename),
        filename=Path(filename).name[:300],
        mime=mime,
        size_bytes=len(content),
        sha256=sha,
        storage_path=str(rel),
    )
    db.add(doc)
    db.flush()
    return doc, True


def delete_document(db: Session, doc: Document) -> None:
    (storage_root() / doc.storage_path).unlink(missing_ok=True)
    db.delete(doc)


def seed_samples(db: Session, user: User) -> list[Document]:
    docs = []
    for path in sorted(SAMPLE_DIR.glob("*.md")):
        doc, _ = create_document(db, user, path.name, path.read_bytes())
        docs.append(doc)
    return docs
