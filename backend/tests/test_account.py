from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select, update

from app.config import get_settings
from app.models import Chunk, User
from app.services.worker import cleanup_demo_users
from tests.conftest import drain, upload


def test_usage_and_activity(client, user):
    upload(client, {"a.md": b"# A\nSome text here."})
    drain()
    u = client.get("/api/account/usage").json()
    assert u["documents"] == 1 and u["chunks"] == 1 and u["storage_bytes"] > 0
    assert [a["action"] for a in client.get("/api/account/activity").json()] == ["document_uploaded", "register"]


def test_meta_reports_ai_status(client, fake_llm):
    assert client.get("/api/meta").json()["ai_enabled"] is True


def test_delete_account_requires_password_and_cascades(client, user, db):
    upload(client, {"a.md": b"# A\nSome text here."})
    drain()
    user_dir = get_settings().storage_dir / user["id"]
    assert user_dir.exists()
    assert client.request("DELETE", "/api/account", json={"password": "wrong"}).status_code == 403
    assert client.request("DELETE", "/api/account", json={"password": "correct horse battery"}).status_code == 204
    assert client.get("/api/auth/me").status_code == 401
    assert db.scalar(select(func.count()).select_from(Chunk)) == 0
    assert not user_dir.exists()


def test_demo_retention_policy(client, db):
    client.post("/api/auth/demo")
    assert cleanup_demo_users(db) == 0
    db.execute(update(User).values(created_at=datetime.now(UTC) - timedelta(hours=25)))
    db.commit()
    assert cleanup_demo_users(db) == 1
    assert db.scalar(select(func.count()).select_from(User)) == 0
