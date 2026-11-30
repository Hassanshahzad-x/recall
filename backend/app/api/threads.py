import json
import logging
import uuid
from collections.abc import Iterator
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import SessionLocal, get_db
from app.models import Document, Message, Thread, User
from app.security import current_user, user_rate_limit
from app.services import answer, retrieval
from app.services.llm import LLMError, get_llm

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/threads", tags=["threads"])
DEFAULT_TITLE = "New thread"
HISTORY_TURNS = 6


class MessageOut(BaseModel):
    id: uuid.UUID
    role: str
    content: str
    sources: list[dict[str, Any]]
    grounding: dict[str, Any] | None
    created_at: datetime


class ThreadOut(BaseModel):
    id: uuid.UUID
    title: str
    document_ids: list[str]
    created_at: datetime
    updated_at: datetime


class ThreadDetail(ThreadOut):
    messages: list[MessageOut]


class ThreadIn(BaseModel):
    title: str | None = Field(None, max_length=200)
    document_ids: list[uuid.UUID] = Field(default_factory=list, max_length=100)


class ThreadPatch(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=200)
    document_ids: list[uuid.UUID] | None = Field(None, max_length=100)


class AskIn(BaseModel):
    content: str = Field(min_length=1, max_length=4000)

    @field_validator("content")
    @classmethod
    def _strip(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Question is empty")
        return v.strip()


def owned_thread(db: Session, user: User, thread_id: uuid.UUID) -> Thread:
    t = db.get(Thread, thread_id)
    if t is None or t.user_id != user.id:
        raise HTTPException(404, "Thread not found")
    return t


def validate_scope(db: Session, user: User, ids: list[uuid.UUID]) -> list[str]:
    """Only the caller's own documents can be put in scope."""
    if not ids:
        return []
    owned = set(db.scalars(select(Document.id).where(Document.user_id == user.id, Document.id.in_(ids))))
    if len(owned) != len(set(ids)):
        raise HTTPException(404, "One or more documents were not found")
    return [str(i) for i in dict.fromkeys(ids)]


def to_out(m: Message) -> MessageOut:
    return MessageOut(id=m.id, role=m.role, content=m.content, sources=m.sources or [],
                      grounding=m.grounding, created_at=m.created_at)


@router.get("", response_model=list[ThreadOut])
def list_threads(limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0),
                 user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(Thread).where(Thread.user_id == user.id)
                      .order_by(Thread.updated_at.desc()).limit(limit).offset(offset))
    return [ThreadOut.model_validate(t, from_attributes=True) for t in rows]


@router.post("", response_model=ThreadDetail, status_code=201)
def create_thread(body: ThreadIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    t = Thread(user_id=user.id, title=(body.title or "").strip() or DEFAULT_TITLE,
               document_ids=validate_scope(db, user, body.document_ids))
    db.add(t)
    db.commit()
    return ThreadDetail(**ThreadOut.model_validate(t, from_attributes=True).model_dump(), messages=[])


@router.get("/{thread_id}", response_model=ThreadDetail)
def get_thread(thread_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    t = owned_thread(db, user, thread_id)
    return ThreadDetail(**ThreadOut.model_validate(t, from_attributes=True).model_dump(),
                        messages=[to_out(m) for m in t.messages])


@router.patch("/{thread_id}", response_model=ThreadOut)
def update_thread(thread_id: uuid.UUID, body: ThreadPatch, user: User = Depends(current_user),
                  db: Session = Depends(get_db)):
    t = owned_thread(db, user, thread_id)
    if body.title is not None:
        t.title = body.title.strip()
    if body.document_ids is not None:
        t.document_ids = validate_scope(db, user, body.document_ids)
    db.commit()
    return ThreadOut.model_validate(t, from_attributes=True)


@router.delete("/{thread_id}", status_code=204)
def delete_thread(thread_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.delete(owned_thread(db, user, thread_id))
    db.commit()


def _sse(event: str, data: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(data, default=str)}\n\n"


@router.post("/{thread_id}/messages", dependencies=[user_rate_limit("ask", 20)])
def ask(thread_id: uuid.UUID, body: AskIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Ask a question. Streams Server-Sent Events: `sources`, `delta`*, then `done` or `error`."""
    thread = owned_thread(db, user, thread_id)
    history = list(thread.messages)[-HISTORY_TURNS:]
    prev_q = next((m.content for m in reversed(history) if m.role == "user"), None)

    if not db.scalar(select(func.count()).select_from(Document)
                     .where(Document.user_id == user.id, Document.status == "ready")):
        raise HTTPException(409, "Upload a document (and wait for it to finish processing) before asking.")

    hits = retrieval.search(db, user.id, answer.retrieval_query(body.content, prev_q),
                            thread.document_ids or None, k=get_settings().retrieval_k)
    sources = answer.sources_from_hits(hits)

    user_msg = Message(thread_id=thread.id, role="user", content=body.content)
    db.add(user_msg)
    if thread.title == DEFAULT_TITLE:
        thread.title = body.content[:80]
    thread.updated_at = func.now()
    db.commit()
    user_msg_out = to_out(user_msg)

    # Prior turns as plain text; old citation markers point at old sources, so strip them.
    convo = [{"role": m.role, "content": answer.strip_markers(m.content) or "(no answer)"} for m in history]
    llm = get_llm()

    def stream() -> Iterator[str]:
        yield _sse("question", user_msg_out.model_dump())
        yield _sse("sources", sources)
        text, mode = "", "ai"
        try:
            if llm is None or not sources:
                mode = "extractive" if llm is None else "ai"
                text = answer.extractive_answer(sources) if llm is None else (
                    f"{answer.NOT_FOUND} Nothing in your library matched this question.")
                if not text.startswith(answer.NOT_FOUND):
                    yield _sse("delta", {"text": text})
            else:
                msgs = [*convo, {"role": "user", "content": answer.build_user_turn(body.content, sources)}]
                buffered = True  # hold the first few chars to strip a NOT_FOUND sentinel before it shows
                for piece in llm.stream_text(answer.SYSTEM_PROMPT, msgs):
                    text += piece
                    if buffered:
                        if len(text) < len(answer.NOT_FOUND) and answer.NOT_FOUND.startswith(text.lstrip()):
                            continue
                        buffered = False
                        out = text.lstrip().removeprefix(answer.NOT_FOUND).lstrip()
                        if out:
                            yield _sse("delta", {"text": out})
                    else:
                        yield _sse("delta", {"text": piece})
        except LLMError as e:
            with SessionLocal() as s:  # roll back the question so a retry doesn't duplicate it
                s.query(Message).filter(Message.id == user_msg_out.id).delete()
                s.commit()
            yield _sse("error", {"message": str(e)})
            return

        not_found = text.lstrip().startswith(answer.NOT_FOUND)
        text = text.lstrip().removeprefix(answer.NOT_FOUND).strip()
        text, cited = answer.validate_citations(text, {s["n"] for s in sources})
        g = answer.grounding(text, cited, len(sources), not_found)
        if mode == "extractive":
            g["level"] = "extractive" if sources else "not_found"
        g["mode"] = mode
        g["model"] = llm.answer_model if llm and mode == "ai" else None
        with SessionLocal() as s:
            msg = Message(thread_id=thread_id, role="assistant", content=text, sources=sources, grounding=g)
            s.add(msg)
            s.commit()
            yield _sse("done", to_out(msg).model_dump())

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
