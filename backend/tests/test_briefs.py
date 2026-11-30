"""Agent workflow tests: plan -> approval gate -> research (tool calls) -> report, plus
permissions, retries, resume and cancellation."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import update

from app.models import Brief
from app.services import agent
from app.services.llm import set_llm
from tests.conftest import FakeLLM, drain, make_client, signup, upload

CONTRACT = (b"# Termination\nEither party may terminate on thirty days notice.\n\n"
            b"# Liability\nLiability is capped at 250,000 dollars.")


def _setup(client):
    upload(client, {"pilot.md": CONTRACT})
    drain()


def _expire_leases(db):
    db.execute(update(Brief).values(locked_until=datetime.now(UTC) - timedelta(seconds=1)))
    db.commit()


def test_full_agent_flow_with_approval_gate(client, user, fake_llm):
    _setup(client)
    b = client.post("/api/briefs", json={"objective": "Review termination and liability terms"}).json()
    assert b["status"] == "planning"
    drain()
    b = client.get(f"/api/briefs/{b['id']}").json()
    assert b["status"] == "awaiting_approval"  # stops for the human; no research yet
    assert b["title"] == "Contract risk review" and len(b["steps"]) == 2
    assert "tools" not in fake_llm.calls
    plan_event = next(e for e in b["events"] if e["kind"] == "plan_created")
    assert plan_event["data"]["note"] == "Assumed all contracts are in scope."

    # Human edits the plan: drop one question, add another.
    steps = [b["steps"][0], {"question": "Which law governs the pilot?"}]
    b = client.put(f"/api/briefs/{b['id']}/plan", json={"steps": steps}).json()
    assert [s["question"] for s in b["steps"]][1] == "Which law governs the pilot?"

    b = client.post(f"/api/briefs/{b['id']}/approve").json()
    assert b["status"] == "researching"
    assert client.post(f"/api/briefs/{b['id']}/approve").status_code == 409

    drain()
    b = client.get(f"/api/briefs/{b['id']}").json()
    assert b["status"] == "completed", b["events"]
    assert b["progress"] == {"done": 2, "total": 2}
    for step in b["steps"]:
        assert "[77]" not in step["finding"]  # citation the tool never returned is stripped
        assert step["citations"] and set(step["citations"]) <= {s["n"] for s in b["sources"]}
    assert "[999]" not in b["report"] and "## Summary" in b["report"]
    kinds = [e["kind"] for e in b["events"]]
    for k in ("created", "plan_created", "plan_edited", "plan_approved", "step_started", "tool_call",
              "step_completed", "synthesis_started", "completed"):
        assert k in kinds

    md = client.get(f"/api/briefs/{b['id']}/export.md")
    assert md.status_code == 200 and "## Sources" in md.text and "attachment" in md.headers["content-disposition"]


def test_agent_tool_is_scoped_to_owner_and_brief_documents(client, user, db):
    # Mallory has a document that matches the agent's query perfectly.
    mallory = make_client()
    signup(mallory, "mallory@example.com")
    upload(mallory, {"m.md": b"# Termination\nMALLORY SECRET termination notice clause."})
    _setup(client)
    upload(client, {"other.md": b"# Termination\nUNSCOPED doc about termination notice."})
    drain()
    docs = {d["filename"]: d["id"] for d in client.get("/api/documents").json()["items"]}

    llm = FakeLLM(tool_queries=[{"query": "termination notice"}])
    set_llm(llm)
    b = client.post("/api/briefs", json={"objective": "Check termination notice terms",
                                         "document_ids": [docs["pilot.md"]]}).json()
    drain()
    client.post(f"/api/briefs/{b['id']}/approve")
    drain()
    joined = "".join(llm.tool_results)
    assert "MALLORY SECRET" not in joined and "UNSCOPED" not in joined
    assert "thirty days notice" in joined


def test_invalid_tool_arguments_are_rejected_not_executed(client, user):
    _setup(client)
    llm = FakeLLM(tool_queries=[{"query": "x"}, {"query": "a" * 1000}, {"wrong": "field"}])
    set_llm(llm)
    b = client.post("/api/briefs", json={"objective": "Check termination notice terms"}).json()
    drain()
    client.post(f"/api/briefs/{b['id']}/approve")
    drain()
    assert all(r.startswith("Invalid arguments") for r in llm.tool_results)
    b = client.get(f"/api/briefs/{b['id']}").json()
    assert b["status"] == "completed"
    assert all(s["grounding"]["level"] == "not_found" for s in b["steps"])


def test_transient_failure_retries_then_succeeds(client, user, db):
    _setup(client)
    llm = FakeLLM(fail_research=1)
    set_llm(llm)
    b = client.post("/api/briefs", json={"objective": "Review termination and liability terms"}).json()
    drain()
    client.post(f"/api/briefs/{b['id']}/approve")
    drain()  # first research attempt fails, brief backs off
    detail = client.get(f"/api/briefs/{b['id']}").json()
    assert detail["status"] == "researching"
    assert any(e["kind"] == "retry" for e in detail["events"])
    _expire_leases(db)
    drain()
    assert client.get(f"/api/briefs/{b['id']}").json()["status"] == "completed"


def test_exhausted_retries_fail_then_resume_keeps_finished_steps(client, user, db):
    _setup(client)
    set_llm(FakeLLM())
    b = client.post("/api/briefs", json={"objective": "Review termination and liability terms"}).json()
    drain()
    client.post(f"/api/briefs/{b['id']}/approve")
    # Research step 1 succeeds, then the provider goes down.
    db.expire_all()
    agent.advance(db, db.get(Brief, b["id"]).id)
    set_llm(FakeLLM(fail_research=10))
    for _ in range(agent.MAX_ATTEMPTS):
        _expire_leases(db)
        drain()
    failed = client.get(f"/api/briefs/{b['id']}").json()
    assert failed["status"] == "failed" and failed["error"]
    assert [s["status"] for s in failed["steps"]] == ["done", "pending"]
    first_finding = failed["steps"][0]["finding"]

    set_llm(FakeLLM())
    assert client.post(f"/api/briefs/{b['id']}/resume").json()["status"] == "researching"
    drain()
    done = client.get(f"/api/briefs/{b['id']}").json()
    assert done["status"] == "completed"
    assert done["steps"][0]["finding"] == first_finding  # checkpointed step was not re-run


def test_cancel_stops_research(client, user, fake_llm):
    _setup(client)
    b = client.post("/api/briefs", json={"objective": "Review termination and liability terms"}).json()
    drain()
    client.post(f"/api/briefs/{b['id']}/approve")
    assert client.post(f"/api/briefs/{b['id']}/cancel").json()["status"] == "cancelled"
    drain()
    b = client.get(f"/api/briefs/{b['id']}").json()
    assert b["status"] == "cancelled" and b["progress"]["done"] == 0


def test_extractive_mode_end_to_end_without_ai(client, user):
    _setup(client)
    b = client.post("/api/briefs", json={"objective": "Review termination and liability terms"}).json()
    assert b["mode"] == "extractive"
    drain()
    b = client.get(f"/api/briefs/{b['id']}").json()
    assert b["status"] == "awaiting_approval" and b["steps"] == []
    assert client.post(f"/api/briefs/{b['id']}/approve").status_code == 422
    client.put(f"/api/briefs/{b['id']}/plan", json={"steps": [{"question": "What is the liability cap?"}]})
    client.post(f"/api/briefs/{b['id']}/approve")
    drain()
    b = client.get(f"/api/briefs/{b['id']}").json()
    assert b["status"] == "completed"
    assert "250,000" in b["steps"][0]["finding"]
    assert "without AI synthesis" in b["report"]


def test_briefs_are_private(client, user, fake_llm):
    _setup(client)
    b = client.post("/api/briefs", json={"objective": "Review termination and liability terms"}).json()
    mallory = make_client()
    signup(mallory, "mallory@example.com")
    for method, path in [("get", ""), ("post", "/approve"), ("post", "/cancel"), ("delete", "")]:
        assert getattr(mallory, method)(f"/api/briefs/{b['id']}{path}").status_code == 404
    assert mallory.put(f"/api/briefs/{b['id']}/plan", json={"steps": [{"question": "hijack?"}]}).status_code == 404
