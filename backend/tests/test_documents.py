from pathlib import Path

from sqlalchemy import select

from app.config import get_settings
from app.models import Chunk, Document
from tests.conftest import drain, make_client, make_pdf, signup, upload

MSA = (b"# Termination\nCustomer may terminate for convenience on ninety days written notice.\n\n"
       b"# Liability\nLiability is capped at twelve months of fees.")


def test_upload_ingest_and_detail(client, user, db):
    r = upload(client, {"msa.md": MSA, "deck.pdf": make_pdf(["Revenue grew in Q3.", "Risks: vendor concentration."])})
    assert r.status_code == 201, r.text
    assert len(r.json()["uploaded"]) == 2
    assert drain() == 2

    items = client.get("/api/documents").json()["items"]
    assert {d["status"] for d in items} == {"ready"}
    pdf = next(d for d in items if d["mime"] == "application/pdf")
    assert pdf["page_count"] == 2 and pdf["insights_status"] == "skipped"  # no LLM configured

    chunks = client.get(f"/api/documents/{pdf['id']}/chunks").json()
    assert [c["page"] for c in chunks] == [1, 2]
    md = next(d for d in items if d["mime"] == "text/markdown")
    assert {c["heading"] for c in client.get(f"/api/documents/{md['id']}/chunks").json()} == {"Termination",
                                                                                               "Liability"}
    f = client.get(f"/api/documents/{pdf['id']}/file")
    assert f.status_code == 200 and f.content.startswith(b"%PDF") and "inline" in f.headers["content-disposition"]


def test_duplicates_and_rejections(client, user):
    upload(client, {"a.md": MSA})
    r = upload(client, {"copy.md": MSA, "fake.pdf": b"not a pdf", "virus.exe": b"MZ"})
    body = r.json()
    assert r.status_code == 201
    assert len(body["duplicates"]) == 1 and len(body["uploaded"]) == 0
    assert {x["filename"] for x in body["rejected"]} == {"fake.pdf", "virus.exe"}
    assert upload(client, {"only-bad.pdf": b"nope"}).status_code == 400


def test_oversized_upload_rejected(client, user, monkeypatch):
    monkeypatch.setattr(get_settings(), "max_upload_mb", 1)
    r = upload(client, {"big.txt": b"a" * (1024 * 1024 + 10)})
    assert r.status_code == 400 and "larger than 1 MB" in r.json()["detail"]


def test_empty_pdf_fails_permanently(client, user):
    upload(client, {"scan.pdf": make_pdf([""])})
    drain()
    d = client.get("/api/documents").json()["items"][0]
    assert d["status"] == "failed" and "OCR" in d["error"]


def test_other_users_cannot_touch_documents(client, user):
    upload(client, {"secret.md": b"# Secret\nThe launch code word is pineapple."})
    drain()
    doc_id = client.get("/api/documents").json()["items"][0]["id"]

    mallory = make_client()
    signup(mallory, "mallory@example.com")
    for method, path in [("get", f"/api/documents/{doc_id}"), ("get", f"/api/documents/{doc_id}/chunks"),
                         ("get", f"/api/documents/{doc_id}/file"), ("delete", f"/api/documents/{doc_id}"),
                         ("post", f"/api/documents/{doc_id}/insights")]:
        assert getattr(mallory, method)(path).status_code == 404, path
    assert mallory.get("/api/search", params={"q": "launch code pineapple"}).json() == []
    assert client.get("/api/search", params={"q": "launch code pineapple"}).json()[0]["document_id"] == doc_id


def test_delete_removes_chunks_and_file(client, user, db):
    upload(client, {"a.md": MSA})
    drain()
    doc = db.scalar(select(Document))
    path = get_settings().storage_dir / doc.storage_path
    assert path.exists()
    assert client.delete(f"/api/documents/{doc.id}").status_code == 204
    assert not Path(path).exists()
    assert db.scalar(select(Chunk).where(Chunk.document_id == doc.id)) is None


def test_hybrid_search_finds_exact_terms(client, user):
    upload(client, {"policy.md": b"# NAC\nNetwork Access Control (NAC) quarantines unmanaged devices.\n\n"
                                 b"# Backups\nDatabases are backed up every six hours."})
    drain()
    hits = client.get("/api/search", params={"q": "NAC quarantine"}).json()
    assert hits[0]["heading"] == "NAC"


def test_insights_generated_when_llm_available(client, user, fake_llm):
    upload(client, {"a.md": MSA})
    drain()
    doc = client.get("/api/documents").json()["items"][0]
    detail = client.get(f"/api/documents/{doc['id']}").json()
    assert detail["insights_status"] == "done"
    assert detail["insights"]["doc_type"] == "contract" and detail["doc_type"] == "contract"
    assert "parse:DocInsights" in fake_llm.calls
