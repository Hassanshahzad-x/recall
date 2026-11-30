from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import AuditLog, Brief, Chunk, Document, Thread, User
from app.security import audit, clear_session, current_user, verify_password
from app.services.llm import get_llm
from app.services.worker import delete_user_files

router = APIRouter(prefix="/api", tags=["account"])


class Meta(BaseModel):
    ai_enabled: bool
    answer_model: str | None
    fast_model: str | None
    embedding_model: str
    max_upload_mb: int
    demo_ttl_hours: int


class Usage(BaseModel):
    documents: int
    chunks: int
    threads: int
    briefs: int
    storage_bytes: int


class AuditOut(BaseModel):
    action: str
    target: str | None
    ip: str | None
    created_at: datetime


class ProfileIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class DeleteIn(BaseModel):
    password: str | None = Field(None, max_length=200)


@router.get("/health")
def health():
    return {"ok": True}


@router.get("/meta", response_model=Meta)
def meta():
    s = get_settings()
    on = get_llm() is not None
    return Meta(ai_enabled=on, answer_model=s.answer_model if on else None, fast_model=s.fast_model if on else None,
                embedding_model=s.embedding_model, max_upload_mb=s.max_upload_mb, demo_ttl_hours=s.demo_ttl_hours)


@router.get("/account/usage", response_model=Usage)
def usage(user: User = Depends(current_user), db: Session = Depends(get_db)):
    def count(model) -> int:
        return db.scalar(select(func.count()).select_from(model).where(model.user_id == user.id)) or 0

    storage = db.scalar(select(func.coalesce(func.sum(Document.size_bytes), 0)).where(Document.user_id == user.id))
    return Usage(documents=count(Document), chunks=count(Chunk), threads=count(Thread), briefs=count(Brief),
                 storage_bytes=storage or 0)


@router.get("/account/activity", response_model=list[AuditOut])
def activity(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(AuditLog).where(AuditLog.user_id == user.id).order_by(AuditLog.id.desc()).limit(30))
    return [AuditOut.model_validate(r, from_attributes=True) for r in rows]


@router.patch("/account", status_code=204)
def update_profile(body: ProfileIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    user.name = body.name.strip()
    db.commit()


@router.delete("/account", status_code=204)
def delete_account(body: DeleteIn, request: Request, response: Response,
                   user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Permanently delete the account, all documents, files, threads and briefs."""
    if not user.is_demo and not verify_password(user.password_hash, body.password or ""):
        raise HTTPException(403, "Password is incorrect.")
    uid = user.id
    audit(db, request, uid, "account_deleted")
    db.delete(user)  # cascades to documents, chunks, threads, messages, briefs, events
    db.commit()
    delete_user_files(uid)
    clear_session(response)
