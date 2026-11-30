from app.services.llm import set_llm
from tests.conftest import FakeLLM, drain, make_client, signup, sse_events, upload

MSA = (b"# Termination\nCustomer may terminate for convenience on ninety days written notice.\n\n"
       b"# Fees\nRenewal fees may increase by no more than seven percent.")


def _ready(client):
    upload(client, {"msa.md": MSA})
    drain()


def _thread(client, **body) -> str:
    return client.post("/api/threads", json=body).json()["id"]


def test_ask_requires_a_ready_document(client, user):
    tid = _thread(client)
    assert client.post(f"/api/threads/{tid}/messages", json={"content": "hi"}).status_code == 409


def test_extractive_mode_without_ai(client, user):
    _ready(client)
    tid = _thread(client)
    r = client.post(f"/api/threads/{tid}/messages", json={"content": "What is the termination notice period?"})
    events = sse_events(r.text)
    kinds = [k for k, _ in events]
    assert kinds[:2] == ["question", "sources"] and kinds[-1] == "done"
    done = events[-1][1]
    assert done["grounding"]["level"] == "extractive" and done["grounding"]["mode"] == "extractive"
    assert "[1]" in done["content"] and "AI synthesis" not in done["content"]
    assert done["sources"][0]["heading"] == "Termination"

    thread = client.get(f"/api/threads/{tid}").json()
    assert [m["role"] for m in thread["messages"]] == ["user", "assistant"]
    assert thread["title"] == "What is the termination notice period?"


def test_ai_answer_citations_are_validated(client, user, fake_llm):
    _ready(client)
    tid = _thread(client)
    r = client.post(f"/api/threads/{tid}/messages", json={"content": "What is the termination notice period?"})
    events = sse_events(r.text)
    streamed = "".join(d["text"] for k, d in events if k == "delta")
    assert "[99]" in streamed  # raw stream shows model output as it arrives...
    done = events[-1][1]
    assert "[99]" not in done["content"]  # ...but the saved answer drops the citation to a non-existent source
    assert done["grounding"]["cited"] == [1]
    assert done["grounding"]["level"] == "grounded"
    assert done["grounding"]["model"] == "fake-answer-model"


def test_not_found_sentinel_is_stripped(client, user):
    set_llm(FakeLLM(answer="NOT_FOUND: The documents don't cover pricing tiers."))
    _ready(client)
    tid = _thread(client)
    events = sse_events(client.post(f"/api/threads/{tid}/messages", json={"content": "Pricing tiers?"}).text)
    assert "NOT_FOUND" not in "".join(d["text"] for k, d in events if k == "delta")
    done = events[-1][1]
    assert done["grounding"]["level"] == "not_found"
    assert done["content"].startswith("The documents don't cover")


def test_llm_error_rolls_back_question(client, user):
    set_llm(FakeLLM(answer="RAISE"))
    _ready(client)
    tid = _thread(client)
    events = sse_events(client.post(f"/api/threads/{tid}/messages", json={"content": "Termination?"}).text)
    assert events[-1][0] == "error"
    assert client.get(f"/api/threads/{tid}").json()["messages"] == []


def test_followups_send_history(client, user, fake_llm):
    _ready(client)
    tid = _thread(client)
    client.post(f"/api/threads/{tid}/messages", json={"content": "What is the termination notice period?"})
    client.post(f"/api/threads/{tid}/messages", json={"content": "And fees?"})
    msgs = client.get(f"/api/threads/{tid}").json()["messages"]
    assert [m["role"] for m in msgs] == ["user", "assistant", "user", "assistant"]


def test_scope_must_be_own_documents(client, user):
    _ready(client)
    doc_id = client.get("/api/documents").json()["items"][0]["id"]
    mallory = make_client()
    signup(mallory, "mallory@example.com")
    assert mallory.post("/api/threads", json={"document_ids": [doc_id]}).status_code == 404
    tid = _thread(client, document_ids=[doc_id])
    assert client.get(f"/api/threads/{tid}").json()["document_ids"] == [doc_id]
    assert mallory.get(f"/api/threads/{tid}").status_code == 404
    assert mallory.post(f"/api/threads/{tid}/messages", json={"content": "x"}).status_code == 404


def test_thread_rename_and_delete(client, user):
    tid = _thread(client)
    assert client.patch(f"/api/threads/{tid}", json={"title": "Renamed"}).json()["title"] == "Renamed"
    assert client.delete(f"/api/threads/{tid}").status_code == 204
    assert client.get("/api/threads").json() == []
