from app.security import COOKIE
from tests.conftest import make_client, signup


def test_register_login_logout_me(client):
    u = signup(client)
    assert u["email"] == "ada@example.com" and not u["is_demo"]
    assert client.get("/api/auth/me").json()["id"] == u["id"]

    client.post("/api/auth/logout")
    assert client.get("/api/auth/me").status_code == 401

    bad = client.post("/api/auth/login", json={"email": "ADA@example.com", "password": "wrong password!"})
    assert bad.status_code == 401
    ok = client.post("/api/auth/login", json={"email": "ADA@example.com", "password": "correct horse battery"})
    assert ok.status_code == 200
    assert client.get("/api/auth/me").status_code == 200


def test_session_cookie_is_httponly(client):
    r = client.post("/api/auth/register", json={"email": "b@example.com", "name": "B", "password": "long enough pw"})
    cookie = r.headers["set-cookie"]
    assert COOKIE in cookie and "HttpOnly" in cookie and "samesite=lax" in cookie.lower()


def test_duplicate_email_and_weak_password(client):
    signup(client)
    assert client.post("/api/auth/register", json={"email": "Ada@Example.com", "name": "A",
                                                   "password": "another long pw"}).status_code == 409
    assert client.post("/api/auth/register", json={"email": "c@example.com", "name": "C",
                                                   "password": "short"}).status_code == 422


def test_tampered_token_rejected(client):
    signup(client)
    token = client.cookies.get(COOKIE)
    client.cookies.clear()
    client.cookies.set(COOKIE, token[:-3] + "abc")
    assert client.get("/api/auth/me").status_code == 401


def test_mutations_require_csrf_header():
    from fastapi.testclient import TestClient

    from app.main import app

    bare = TestClient(app)
    r = bare.post("/api/auth/register", json={"email": "x@example.com", "name": "X", "password": "long enough pw"})
    assert r.status_code == 403


def test_login_rate_limited(client):
    signup(client)
    codes = [client.post("/api/auth/login", json={"email": "ada@example.com", "password": "nope nope"}).status_code
             for _ in range(11)]
    assert codes[:10] == [401] * 10 and codes[10] == 429


def test_demo_workspace_is_seeded_and_isolated(client):
    r = client.post("/api/auth/demo")
    assert r.status_code == 201 and r.json()["is_demo"]
    docs = client.get("/api/documents").json()
    assert docs["total"] == 4 and all(d["status"] == "queued" for d in docs["items"])
    other = make_client()
    other.post("/api/auth/demo")
    assert {d["id"] for d in other.get("/api/documents").json()["items"]}.isdisjoint(
        {d["id"] for d in docs["items"]})


def test_failed_login_is_audited(client, db):
    from sqlalchemy import select

    from app.models import AuditLog

    signup(client)
    client.post("/api/auth/login", json={"email": "ada@example.com", "password": "wrong wrong"})
    actions = list(db.scalars(select(AuditLog.action).order_by(AuditLog.id)))
    assert actions == ["register", "login_failed"]
