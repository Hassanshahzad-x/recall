import threading
import time
import uuid
from collections import defaultdict, deque
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import AuditLog, User

COOKIE = "recall_session"
CSRF_HEADER = "x-recall-client"
_hasher = PasswordHasher()
# Verified against when the email doesn't exist, so login timing doesn't reveal accounts.
_DUMMY_HASH = _hasher.hash("timing-equalizer")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    try:
        return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except VerificationError:
        return False


def issue_session(response: Response, user: User) -> None:
    s = get_settings()
    exp = datetime.now(UTC) + timedelta(days=s.session_days)
    token = jwt.encode({"sub": str(user.id), "exp": exp}, s.secret_key, algorithm="HS256")
    response.set_cookie(
        COOKIE,
        token,
        max_age=s.session_days * 86400,
        httponly=True,
        secure=s.cookie_secure,
        samesite=s.cookie_samesite,  # type: ignore[arg-type]
        path="/",
    )


def clear_session(response: Response) -> None:
    s = get_settings()
    response.delete_cookie(COOKIE, path="/", secure=s.cookie_secure, samesite=s.cookie_samesite)  # type: ignore[arg-type]


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, "Not signed in")
    try:
        payload = jwt.decode(token, get_settings().secret_key, algorithms=["HS256"])
        user = db.get(User, uuid.UUID(payload["sub"]))
    except (jwt.PyJWTError, KeyError, ValueError):
        user = None
    if user is None:
        raise HTTPException(401, "Session expired")
    return user


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def audit(db: Session, request: Request | None, user_id, action: str, target: str | None = None) -> None:
    db.add(AuditLog(user_id=user_id, action=action, target=target, ip=client_ip(request) if request else None))


class RateLimiter:
    """Sliding-window limiter keyed by (bucket, identity).

    ponytail: in-process memory, so limits are per API replica. Move to Redis
    (INCR + EXPIRE) when running more than one instance.
    """

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, key: str, limit: int, window_s: float) -> None:
        now = time.monotonic()
        with self._lock:
            q = self._hits[key]
            while q and q[0] <= now - window_s:
                q.popleft()
            if len(q) >= limit:
                retry = int(window_s - (now - q[0])) + 1
                raise HTTPException(429, "Too many requests, slow down.", headers={"Retry-After": str(retry)})
            q.append(now)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


limiter = RateLimiter()


def ip_rate_limit(bucket: str, limit: int, window_s: float = 60):
    """Dependency for anonymous endpoints (login, signup, demo): limit per client IP."""

    def dep(request: Request) -> None:
        limiter.check(f"{bucket}:{client_ip(request)}", limit, window_s)

    return Depends(dep)


def user_rate_limit(bucket: str, limit: int, window_s: float = 60):
    """Dependency for authenticated endpoints: limit per user."""

    def dep(user: User = Depends(current_user)) -> None:
        limiter.check(f"{bucket}:{user.id}", limit, window_s)

    return Depends(dep)
