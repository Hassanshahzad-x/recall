import uuid
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import Chunk, Document, User
from app.security import audit, current_user, user_rate_limit
from app.services import ingest, retrieval
from app.services.library import create_document, delete_document
from app.services.llm import get_llm
from app.services.worker import file_path

router = APIRouter(prefix="/api", tags=["documents"])
MAX_FILES = 20


class DocumentOut(BaseModel):
    id: uuid.UUID
    title: str
    filename: str
    mime: str
    size_bytes: int
    status: str
    error: str | None
    page_count: int | None
    chunk_count: int
    insights_status: str
    doc_type: str | None = None
    summary: str | None = None
    created_at: datetime
    processed_at: datetime | None

    @classmethod
    def of(cls, d: Document) -> "DocumentOut":
        ins = d.insights or {}
        return cls.model_validate(
            {**{k: getattr(d, k) for k in cls.model_fields if hasattr(d, k)},
             "doc_type": ins.get("doc_type"), "summary": ins.get("summary")}
        )


class DocumentDetail(DocumentOut):
    insights: dict[str, Any] | None
    char_count: int


class DocumentPage(BaseModel):
    items: list[DocumentOut]
    total: int


class UploadResult(BaseModel):
    uploaded: list[DocumentOut]
    duplicates: list[DocumentOut]
    rejected: list[dict[str, str]]


class ChunkOut(BaseModel):
    id: uuid.UUID
    ordinal: int
    page: int | None
    heading: str | None
    text: str


def owned_document(db: Session, user: User, doc_id: uuid.UUID) -> Document:
    doc = db.get(Document, doc_id)
    # Same 404 for "missing" and "someone else's", so ids can't be probed.
    if doc is None or doc.user_id != user.id:
        raise HTTPException(404, "Document not found")
    return doc


@router.get("/documents", response_model=DocumentPage)
def list_documents(
    q: str | None = Query(None, max_length=200),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    base = select(Document).where(Document.user_id == user.id)
    if q:
        base = base.where(Document.title.icontains(q, autoescape=True))
    total = db.scalar(select(func.count()).select_from(base.subquery()))
    docs = db.scalars(base.order_by(Document.created_at.desc()).limit(limit).offset(offset))
    return DocumentPage(items=[DocumentOut.of(d) for d in docs], total=total or 0)


@router.post("/documents", response_model=UploadResult, status_code=201,
             dependencies=[user_rate_limit("upload", 30)])
def upload_documents(
    request: Request,
    files: list[UploadFile] = File(...),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    if len(files) > MAX_FILES:
        raise HTTPException(400, f"Upload at most {MAX_FILES} files at a time.")
    max_bytes = get_settings().max_upload_mb * 1024 * 1024
    result = UploadResult(uploaded=[], duplicates=[], rejected=[])
    for f in files:
        name = f.filename or "upload"
        content = f.file.read(max_bytes + 1)  # bounded read: never load more than the limit
        try:
            doc, created = create_document(db, user, name, content)
        except ingest.InvalidFile as e:
            result.rejected.append({"filename": name, "reason": str(e)})
            continue
        (result.uploaded if created else result.duplicates).append(DocumentOut.of(doc))
        if created:
            audit(db, request, user.id, "document_uploaded", str(doc.id))
    db.commit()
    if not result.uploaded and not result.duplicates:
        raise HTTPException(400, result.rejected[0]["reason"] if result.rejected else "No files received.")
    return result


@router.get("/documents/{doc_id}", response_model=DocumentDetail)
def get_document(doc_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    d = owned_document(db, user, doc_id)
    return DocumentDetail.model_validate({**DocumentOut.of(d).model_dump(), "insights": d.insights,
                                          "char_count": d.char_count})


@router.get("/documents/{doc_id}/chunks", response_model=list[ChunkOut])
def document_chunks(
    doc_id: uuid.UUID,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    owned_document(db, user, doc_id)
    rows = db.scalars(
        select(Chunk).where(Chunk.document_id == doc_id).order_by(Chunk.ordinal).limit(limit).offset(offset)
    )
    return [ChunkOut(id=c.id, ordinal=c.ordinal, page=c.page, heading=c.heading, text=c.text) for c in rows]


@router.get("/documents/{doc_id}/file")
def download_document(doc_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    d = owned_document(db, user, doc_id)
    path = file_path(d)
    if not path.exists():
        raise HTTPException(410, "Original file is no longer stored")
    inline = d.mime == ingest.PDF  # PDFs open in the browser viewer (supports #page=N); others download
    media = "text/plain; charset=utf-8" if d.mime.startswith("text/") else d.mime
    return FileResponse(path, media_type=media, filename=d.filename,
                        content_disposition_type="inline" if inline else "attachment")


@router.delete("/documents/{doc_id}", status_code=204)
def remove_document(doc_id: uuid.UUID, request: Request, user: User = Depends(current_user),
                    db: Session = Depends(get_db)):
    d = owned_document(db, user, doc_id)
    delete_document(db, d)
    audit(db, request, user.id, "document_deleted", str(doc_id))
    db.commit()


@router.post("/documents/{doc_id}/insights", response_model=DocumentOut, status_code=202)
def regenerate_insights(doc_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    d = owned_document(db, user, doc_id)
    if get_llm() is None:
        raise HTTPException(503, "AI isn't configured on this server (ANTHROPIC_API_KEY is not set).")
    if d.status != "ready":
        raise HTTPException(409, "Document is still processing.")
    d.insights_status, d.attempts, d.locked_until = "pending", 0, None
    db.commit()
    return DocumentOut.of(d)


class SearchHit(BaseModel):
    chunk_id: str
    document_id: str
    document_title: str
    page: int | None
    heading: str | None
    text: str
    score: float
    similarity: float


@router.get("/search", response_model=list[SearchHit], dependencies=[user_rate_limit("search", 60)])
def search(
    q: str = Query(..., min_length=2, max_length=500),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return [SearchHit(**h.__dict__) for h in retrieval.search(db, user.id, q, k=10)]
