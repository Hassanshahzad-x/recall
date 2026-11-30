"""Test setup: a real Postgres+pgvector database (migrated with Alembic), offline embeddings,
and a scripted fake LLM. Requires the docker-compose `db` service (or TEST_DATABASE_URL)."""

import json
import os
import re
import tempfile
from pathlib import Path

os.environ["DATABASE_URL"] = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+psycopg://recall:recall@localhost:54330/recall_test"
)
os.environ["RUN_WORKER"] = "false"
os.environ["ANTHROPIC_API_KEY"] = ""
os.environ["STORAGE_DIR"] = tempfile.mkdtemp(prefix="recall-test-")

import pytest  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app.db import SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.security import limiter  # noqa: E402
from app.services import enrich  # noqa: E402
from app.services.agent import Plan, PlanStep  # noqa: E402
from app.services.embeddings import HashEmbedder, set_embedder  # noqa: E402
from app.services.llm import LLMError, set_llm  # noqa: E402

BACKEND = Path(__file__).resolve().parent.parent


@pytest.fixture(scope="session", autouse=True)
def _migrate():
    cfg = Config(str(BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND / "migrations"))
    command.downgrade(cfg, "base")
    command.upgrade(cfg, "head")
    yield
    engine.dispose()


@pytest.fixture(autouse=True)
def _clean():
    with engine.begin() as c:
        c.execute(text("TRUNCATE users, audit_log RESTART IDENTITY CASCADE"))
    limiter.reset()
    set_embedder(HashEmbedder())
    set_llm(None)
    yield
    set_llm(None)


@pytest.fixture
def db():
    with SessionLocal() as s:
        yield s


def make_client() -> TestClient:
    return TestClient(app, headers={"x-recall-client": "1"})


@pytest.fixture
def client() -> TestClient:
    return make_client()


def signup(c: TestClient, email: str = "ada@example.com", password: str = "correct horse battery") -> dict:
    r = c.post("/api/auth/register", json={"email": email, "name": "Ada", "password": password})
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
def user(client) -> dict:
    return signup(client)


def upload(c: TestClient, files: dict[str, bytes]):
    return c.post("/api/documents", files=[("files", (name, data)) for name, data in files.items()])


def drain() -> int:
    from app.services.worker import run_until_idle

    return run_until_idle()


def sse_events(body: str) -> list[tuple[str, dict]]:
    out = []
    for block in body.strip().split("\n\n"):
        m = re.match(r"event: (\w+)\ndata: (.*)", block, re.S)
        if m:
            out.append((m.group(1), json.loads(m.group(2))))
    return out


def make_pdf(pages: list[str]) -> bytes:
    """Build a minimal valid PDF with one line of text per page (no PDF library needed)."""
    objs: list[bytes] = []
    n_pages = len(pages)
    kids = " ".join(f"{3 + 2 * i} 0 R" for i in range(n_pages))
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objs.append(f"<< /Type /Pages /Kids [{kids}] /Count {n_pages} >>".encode())
    font_id = 3 + 2 * n_pages
    for i, txt in enumerate(pages):
        safe = txt.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        stream = f"BT /F1 12 Tf 72 720 Td ({safe}) Tj ET".encode()
        objs.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {4 + 2 * i} 0 R "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> >>".encode()
        )
        objs.append(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    out += b"".join(f"{o:010d} 00000 n \n".encode() for o in offsets)
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


class FakeLLM:
    """Scripted stand-in for app.services.llm.LLM. Records calls for assertions."""

    answer_model = "fake-answer-model"
    fast_model = "fake-fast-model"

    def __init__(self, answer: str = "The notice period is 90 days [1]. Fees rise at most 7% [1][99].",
                 fail_research: int = 0, tool_queries: list | None = None):
        self.answer = answer
        self.fail_research = fail_research
        self.tool_queries = tool_queries or [{"query": "termination notice"}]
        self.calls: list[str] = []
        self.tool_results: list[str] = []

    def stream_text(self, system, messages, max_tokens=4000):
        self.calls.append("stream")
        if system.startswith("You write the final research brief"):
            findings = messages[-1]["content"]
            markers = re.findall(r"\[\d+\]", findings)
            yield "## Summary\nCombined findings " + "".join(markers[:3]) + " and a bogus cite [999].\n"
            yield "## Gaps and open questions\nNone noted."
            return
        if self.answer == "RAISE":
            raise LLMError("AI provider is temporarily unavailable.")
        for i in range(0, len(self.answer), 7):
            yield self.answer[i:i + 7]

    def parse(self, system, prompt, schema, fast=False, max_tokens=4000):
        self.calls.append(f"parse:{schema.__name__}")
        if schema is Plan:
            return Plan(title="Contract risk review", note="Assumed all contracts are in scope.", steps=[
                PlanStep(question="What are the termination notice periods?", rationale="Exit planning"),
                PlanStep(question="What are the liability caps?", rationale="Exposure"),
            ])
        if schema is enrich.DocInsights:
            return enrich.DocInsights(
                summary="A test document.", doc_type="contract", key_points=["Point A"],
                entities=[enrich.Entity(name="Acme", kind="organization")],
                key_dates=[enrich.KeyDate(date="April 1, 2025", description="Effective date")],
                suggested_questions=["What is the notice period?"],
            )
        raise AssertionError(f"unexpected schema {schema}")

    def run_tools(self, system, prompt, tools, handle, max_calls=4, max_tokens=4000):
        self.calls.append("tools")
        if self.fail_research > 0:
            self.fail_research -= 1
            raise LLMError("AI provider is temporarily unavailable.")
        outputs = []
        for args in self.tool_queries:
            try:
                outputs.append(handle("search_documents", args))
            except ValueError as e:
                outputs.append(f"Invalid arguments: {e}")
        self.tool_results.extend(outputs)
        nums = re.findall(r'<passage n="(\d+)"', "".join(outputs))
        if not nums:
            return "INSUFFICIENT: nothing relevant.", len(outputs)
        return f"The documents say something relevant [{nums[0]}]. Unsupported claim [77].", len(outputs)


@pytest.fixture
def fake_llm() -> FakeLLM:
    llm = FakeLLM()
    set_llm(llm)
    return llm
