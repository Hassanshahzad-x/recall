import secrets
import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, EmailStr, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import User
from app.security import (
    audit,
    clear_session,
    current_user,
    hash_password,
    ip_rate_limit,
    issue_session,
    verify_password,
)
from app.services.library import seed_samples

router = APIRouter(prefix="/api/auth", tags=["auth"])


class UserOut(BaseModel):
    id: uuid.UUID
    email: str
    name: str
    is_demo: bool
    created_at: datetime


class RegisterIn(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=10, max_length=200)

    @field_validator("name")
    @classmethod
    def _strip(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Name is required")
        return v.strip()


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(max_length=200)


@router.post("/register", response_model=UserOut, status_code=201, dependencies=[ip_rate_limit("register", 5)])
def register(body: RegisterIn, request: Request, response: Response, db: Session = Depends(get_db)):
    email = body.email.lower()
    if db.scalar(select(User.id).where(func.lower(User.email) == email)):
        raise HTTPException(409, "An account with this email already exists.")
    user = User(email=email, name=body.name, password_hash=hash_password(body.password))
    db.add(user)
    db.flush()
    audit(db, request, user.id, "register")
    db.commit()
    issue_session(response, user)
    return user


@router.post("/login", response_model=UserOut, dependencies=[ip_rate_limit("login", 10)])
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(func.lower(User.email) == body.email.lower()))
    if not verify_password(user.password_hash if user else None, body.password) or user is None:
        audit(db, request, user.id if user else None, "login_failed", body.email.lower()[:200])
        db.commit()
        raise HTTPException(401, "Incorrect email or password.")
    audit(db, request, user.id, "login")
    db.commit()
    issue_session(response, user)
    return user


@router.post("/logout", status_code=204)
def logout(response: Response):
    clear_session(response)


@router.post("/demo", response_model=UserOut, status_code=201, dependencies=[ip_rate_limit("demo", 5)])
def demo(request: Request, response: Response, db: Session = Depends(get_db)):
    """Create an isolated, temporary demo workspace pre-loaded with sample documents."""
    user = User(
        email=f"demo-{secrets.token_hex(6)}@demo.recall.local",
        name="Demo user",
        password_hash=hash_password(secrets.token_urlsafe(32)),  # unguessable; demo sign-in is cookie-only
        is_demo=True,
    )
    db.add(user)
    db.flush()
    seed_samples(db, user)
    audit(db, request, user.id, "demo_started")
    db.commit()
    issue_session(response, user)
    return user


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(current_user)):
    return user
