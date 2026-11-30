import re
import uuid
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.threads import validate_scope
from app.db import get_db
from app.models import Brief, Document, User
from app.security import audit, current_user, user_rate_limit
from app.services.agent import MAX_STEPS, clean_steps, event
from app.services.llm import get_llm

router = APIRouter(prefix="/api/briefs", tags=["briefs"])


class EventOut(BaseModel):
    id: int
    kind: str
    message: str
    data: dict[str, Any] | None
    created_at: datetime


class BriefOut(BaseModel):
    id: uuid.UUID
    title: str
    objective: str
    status: str
    mode: str
    document_ids: list[str]
    progress: dict[str, int]
    created_at: datetime
    updated_at: datetime


class BriefDetail(BriefOut):
    steps: list[dict[str, Any]]
    report: str | None
    sources: list[dict[str, Any]]
    error: str | None
    events: list[EventOut]


class BriefIn(BaseModel):
    objective: str = Field(min_length=10, max_length=2000)
    document_ids: list[uuid.UUID] = Field(default_factory=list, max_length=100)


class StepIn(BaseModel):
    id: str | None = Field(None, max_length=40)
    question: str = Field(min_length=5, max_length=300)
    rationale: str = Field("", max_length=300)


class PlanIn(BaseModel):
    steps: list[StepIn] = Field(min_length=1, max_length=MAX_STEPS)


def _out(b: Brief) -> dict:
    done = sum(1 for s in b.steps if s.get("status") == "done")
    return {
        "id": b.id, "title": b.title, "objective": b.objective, "status": b.status, "mode": b.mode,
        "document_ids": b.document_ids, "progress": {"done": done, "total": len(b.steps)},
        "created_at": b.created_at, "updated_at": b.updated_at,
    }


def _detail(b: Brief) -> BriefDetail:
    return BriefDetail(
        **_out(b), steps=b.steps, report=b.report, sources=b.sources, error=b.error,
        events=[EventOut.model_validate(e, from_attributes=True) for e in b.events],
    )


def owned_brief(db: Session, user: User, brief_id: uuid.UUID, lock: bool = False) -> Brief:
    b = db.get(Brief, brief_id, with_for_update=lock)
    if b is None or b.user_id != user.id:
        raise HTTPException(404, "Brief not found")
    return b


def _require(b: Brief, *statuses: str) -> None:
    if b.status not in statuses:
        raise HTTPException(409, f"Brief is {b.status.replace('_', ' ')}; this action isn't available.")


@router.get("", response_model=list[BriefOut])
def list_briefs(limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0),
                user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(Brief).where(Brief.user_id == user.id)
                      .order_by(Brief.created_at.desc()).limit(limit).offset(offset))
    return [BriefOut(**_out(b)) for b in rows]


@router.post("", response_model=BriefDetail, status_code=201, dependencies=[user_rate_limit("brief", 10)])
def create_brief(body: BriefIn, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    ready = db.scalar(select(Document.id).where(Document.user_id == user.id, Document.status == "ready").limit(1))
    if ready is None:
        raise HTTPException(409, "Upload at least one document before starting a brief.")
    b = Brief(
        user_id=user.id,
        objective=body.objective.strip(),
        title=body.objective.strip()[:70],
        document_ids=validate_scope(db, user, body.document_ids),
        mode="ai" if get_llm() else "extractive",
    )
    db.add(b)
    db.flush()
    event(db, b, "created", "Brief created. Drafting a research plan." if b.mode == "ai"
          else "Brief created (extractive mode: AI isn't configured).")
    audit(db, request, user.id, "brief_created", str(b.id))
    db.commit()
    db.refresh(b)
    return _detail(b)


@router.get("/{brief_id}", response_model=BriefDetail)
def get_brief(brief_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return _detail(owned_brief(db, user, brief_id))


@router.put("/{brief_id}/plan", response_model=BriefDetail)
def update_plan(brief_id: uuid.UUID, body: PlanIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Human-in-the-loop: the user edits, removes or adds questions before approving."""
    b = owned_brief(db, user, brief_id, lock=True)
    _require(b, "awaiting_approval")
    steps = clean_steps([s.model_dump() for s in body.steps])
    if not steps:
        raise HTTPException(422, "Add at least one research question.")
    b.steps = steps
    event(db, b, "plan_edited", f"Plan edited by you ({len(steps)} questions).")
    db.commit()
    return _detail(b)


@router.post("/{brief_id}/approve", response_model=BriefDetail)
def approve(brief_id: uuid.UUID, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    b = owned_brief(db, user, brief_id, lock=True)
    _require(b, "awaiting_approval")
    if not b.steps:
        raise HTTPException(422, "Add at least one research question before approving.")
    b.status, b.locked_until = "researching", None
    event(db, b, "plan_approved", f"You approved the plan. Researching {len(b.steps)} questions.")
    audit(db, request, user.id, "brief_approved", str(b.id))
    db.commit()
    return _detail(b)


@router.post("/{brief_id}/cancel", response_model=BriefDetail)
def cancel(brief_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    b = owned_brief(db, user, brief_id, lock=True)
    _require(b, "planning", "awaiting_approval", "researching")
    b.status, b.locked_until = "cancelled", None
    event(db, b, "cancelled", "Cancelled by you.")
    db.commit()
    return _detail(b)


@router.post("/{brief_id}/resume", response_model=BriefDetail)
def resume(brief_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Restart a failed or cancelled brief from its last checkpoint. Finished steps are kept."""
    b = owned_brief(db, user, brief_id, lock=True)
    _require(b, "failed", "cancelled")
    if not b.steps:
        b.status = "planning"
    else:
        b.status = "researching"
        b.steps = [{**s, "attempts": 0} if s["status"] != "done" else s for s in b.steps]
    b.error, b.locked_until = None, None
    event(db, b, "resumed", "Resumed from the last completed step.")
    db.commit()
    return _detail(b)


@router.delete("/{brief_id}", status_code=204)
def delete_brief(brief_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.delete(owned_brief(db, user, brief_id))
    db.commit()


@router.get("/{brief_id}/export.md", response_class=PlainTextResponse)
def export_markdown(brief_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    b = owned_brief(db, user, brief_id)
    if b.status != "completed" or not b.report:
        raise HTTPException(409, "Brief isn't finished yet.")
    lines = [f"# {b.title}", "", f"> Objective: {b.objective}", "", b.report, "", "## Sources", ""]
    for s in b.sources:
        loc = f", p. {s['page']}" if s.get("page") else (f", § {s['heading']}" if s.get("heading") else "")
        quote = re.sub(r"\s+", " ", s["text"])[:240]
        lines.append(f"[{s['n']}] {s['document_title']}{loc}: \"{quote}…\"")
    safe = re.sub(r"[^A-Za-z0-9 _-]", "", b.title)[:60].strip() or "brief"
    return PlainTextResponse("\n".join(lines), media_type="text/markdown; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="{safe}.md"'})
