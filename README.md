# Recall

Recall answers questions about your contracts, policies and reports in plain language, and shows the exact passage behind every sentence.

![Recall landing page](docs/screenshots/landing.png)

It started as "Recaller AI", a Flask + FAISS prototype that had one global index for every visitor and wiped all uploads on page load. This is a rebuild into a product: accounts, hybrid retrieval, server-verified citations, an approval-gated research agent and a redesigned interface. [`docs/PRODUCT.md`](docs/PRODUCT.md) records the discovery findings, product strategy and architecture decisions.

## What it does

- **Cited answers.** Ask a question and Recall retrieves the most relevant passages from your documents, then streams an answer in which every claim carries a citation. Click a citation to open the passage, with its document, page or section, and jump to it in the full document.
- **Visible uncertainty.** Citations are checked on the server after generation: markers that don't match a retrieved passage are removed, and a grounding level is computed from how much of the answer is cited (*Fully cited*, *Partly cited*, *Not cited*). If your documents don't cover the question, Recall says *Not in your documents* instead of guessing.
- **Research briefs (agent).** Give an objective such as "compare termination and liability terms across our vendor contracts". Claude drafts a research plan, and the brief **waits for you to edit and approve it**. It then researches each question with a scoped search tool, checkpointing after every question. Finally it writes a cited brief with a *Gaps and open questions* section. Briefs survive restarts, retry transient failures with backoff, can be stopped and resumed, log every step and tool call, and export to Markdown.
- **Document overviews.** Each upload gets a summary, document type, key points, key dates, the parties it mentions and suggested questions (structured output from Claude Haiku).
- **Hybrid search.** Semantic search with pgvector, plus Postgres full-text search for exact terms such as clause numbers and acronyms, fused with reciprocal rank fusion.
- **Works without an API key.** Upload, ingestion, search, citations and briefs with a hand-written plan all run locally. Answers then show the most relevant passages, labeled *Quoted passages*. Nothing is mocked or presented as AI output.
- **Sample workspace.** "Try the sample workspace" creates a private, throwaway account seeded with four fictional documents. They contain a deliberate conflict between a contract and a policy, so cross-document questions have a real answer. The sample is deleted after 24 hours.

| Ask, with the source pane open | A document's passages | Mobile |
|---|---|---|
| ![](docs/screenshots/ask-sources.png) | ![](docs/screenshots/doc.png) | ![](docs/screenshots/mobile-ask.png) |

The screenshots were taken without an API key, so the answer shown is in quoted-passages mode.

## How it works

```
Browser (React + TS) ──/api──▶ FastAPI ──▶ Postgres 16 + pgvector
   SSE answer stream             │           users, documents, chunks (vector + tsvector),
                                 │           threads/messages, briefs/events, audit_log
                                 ├──▶ fastembed all-MiniLM-L6-v2 (local ONNX)
                                 ├──▶ Claude API (answers, plans, tool use, overviews)
                                 └──  worker thread: claims ingest + brief jobs from Postgres
                                       (FOR UPDATE SKIP LOCKED, leases, retries)
```

**Ingestion.**
- Each upload is checked by content: PDF magic bytes, a DOCX zip structure, or UTF-8 text. The extension is not trusted.
- Files are deduplicated by SHA-256 and stored under ID-based paths.
- A background worker extracts text per page (PDF) or per heading (DOCX, Markdown) and splits it into sentence-aligned, overlapping passages that never cross a page or section boundary. It then embeds the passages and writes them with a generated `tsvector`.
- Re-processing replaces a document's passages without duplicating them. Scanned PDFs with no text layer fail with a clear message.

**Answering.**
- The question is run through hybrid retrieval scoped by `user_id` in SQL (and optionally to selected documents). The top 8 passages are sent to Claude as escaped `<source>` blocks, with instructions to cite each claim and to treat document text as untrusted data.
- The answer streams over Server-Sent Events.
- After the stream ends, the server validates the citations, computes the grounding level, and stores the answer with its sources so history shows exactly what the model saw.

**Briefs.** The agent is a persisted state machine rather than a framework: `planning → awaiting_approval → researching → completed`, with `failed` and `cancelled`.
- Each worker tick runs one unit of work (plan, one research question, or the final report) and commits a checkpoint.
- The only tool, `search_documents`, is read-only. Its arguments are validated with Pydantic, and `user_id` and the document scope are injected by the server, never taken from the model.
- A finding may only cite passages its own searches returned. The report may only cite markers present in the findings.

**Models.**
- `claude-opus-5-5` writes answers, plans and briefs, with the server-side fallback beta enabled.
- `claude-haiku-5-5` writes document overviews.
- Both are configurable.
- Refusals, truncation and API errors become readable messages. A failed answer rolls back the question so a retry doesn't duplicate it.

## Running locally

Requirements: Docker, [uv](https://docs.astral.sh/uv/), Node 20+.

```bash
# 1. Postgres with pgvector on localhost:54330
docker compose up -d db

# 2. API on :8000 (first run downloads the 90 MB embedding model)
cd backend
cp .env.example .env          # optionally set ANTHROPIC_API_KEY
uv sync
uv run alembic upgrade head
uv run uvicorn app.main:app --reload

# 3. Web app on :5173 (proxies /api to :8000)
cd ../frontend
npm install
npm run dev
```

Open http://localhost:5173 and choose **Try the sample workspace**, or create an account and upload your own files.

To run the API in Docker instead of step 2: `SECRET_KEY=$(openssl rand -hex 32) docker compose --profile full up --build`.

### Configuration

All settings are environment variables (or `backend/.env`). See [`backend/.env.example`](backend/.env.example).

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | `postgresql+psycopg://recall:recall@localhost:54330/recall` | Postgres 16 with the `vector` extension available |
| `SECRET_KEY` | dev-only value | **Required in production**: 32+ random characters. Signs session tokens |
| `ENV` | `development` | `production` refuses to start without a strong secret and secure cookies |
| `ANTHROPIC_API_KEY` | empty | Enables AI answers, plans, briefs and overviews |
| `ANSWER_MODEL` / `FAST_MODEL` | `claude-opus-5-5` / `claude-haiku-5-5` | |
| `CORS_ORIGINS` | `http://localhost:5173` | Only needed if the browser calls the API cross-origin |
| `COOKIE_SECURE` / `COOKIE_SAMESITE` | `false` / `lax` | Set `COOKIE_SECURE=true` behind HTTPS |
| `STORAGE_DIR` | `storage` | Uploaded originals. Mount a volume in production |
| `MAX_UPLOAD_MB` | `20` | Per file |
| `DEMO_TTL_HOURS` | `24` | Sample workspaces are deleted after this |
| `RUN_WORKER` | `true` | Background worker inside the API process |

## Tests

```bash
cd backend
uv run pytest -q                 # 45 tests against a real pgvector database (recall_test)
uv run pytest -m eval -s         # retrieval eval with the real embedding model
uv run ruff check .

cd ../frontend
npm run lint && npm run typecheck && npm test   # Vitest + Testing Library
npm run e2e                      # Playwright, against a running API + web app
```

- **Backend tests** cover:
  - Auth: hashing, httpOnly cookie, tampered tokens, CSRF header, rate limits, audit log.
  - File validation, PDF pages and DOCX headings, chunking.
  - Per-user isolation on every document, thread, brief and search route.
  - Streaming answers, citation stripping, the not-found path, error rollback.
  - The full agent: approval gate, plan edits, tool scoping against another user's matching documents, invalid tool arguments, retries with backoff, failure then resume from a checkpoint, cancellation, and the no-AI path.
  - Account deletion and demo retention.
- **The Claude client** is replaced by a deterministic fake in tests. Its outputs include deliberately bogus citations, so the validation code is exercised.
- **Retrieval eval:** 8 questions over the sample workspace. Current results with `all-MiniLM-L6-v2`: **recall@5 = 1.00, recall@3 = 0.75, MRR = 0.74**.
- **The e2e test** walks the sample-workspace journey: ask, open a citation, jump to the document, run a brief through approval to a finished report, delete the account.

CI (`.github/workflows/ci.yml`) runs all of the above on every push and pull request.

## Deploying

- **API:** build `backend/Dockerfile`. It runs migrations on start, serves on port 8000, runs as a non-root user, and has the embedding model baked in. Give it Postgres with pgvector, a persistent volume for `STORAGE_DIR`, `ENV=production`, `SECRET_KEY` and `COOKIE_SECURE=true`.
- **Web:** `npm run build` and serve `frontend/dist` as a single-page app. Keep the API on the same site by proxying `/api/*` to it, for example with a Netlify rule `/api/*  https://your-api.example.com/api/:splat  200`, an nginx `location /api/`, or a Vercel rewrite. The session cookie then stays first-party and no CORS setup is needed.
- **Scaling:** job claiming is safe across replicas. The rate limiter is in-memory, so limits apply per replica (see Limitations).

## Security

- Passwords are hashed with argon2. Login has uniform timing for unknown emails and is rate-limited.
- Sessions are HS256 JWTs in an httpOnly, SameSite cookie. JavaScript never sees a token.
- Every state-changing request must send an `x-recall-client` header, which a cross-site form can't do.
- Every query filters by the session's `user_id`. Another user's resources return 404, not 403.
- Uploads are validated by content and size and stored under generated names.
- Prompt-injection defense:
  - Document text is escaped and wrapped in tagged blocks, and the model is told to treat it as data.
  - The agent's only tool is read-only, server-scoped and argument-validated.
  - The model's output is rendered as React elements, never as HTML.
- An audit log records sign-ins, failed sign-ins, uploads, deletions and agent approvals. Users can see it in Settings.
- Security headers are set (`nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`). Secrets are only read from the environment.

## Limitations and what isn't done

- **AI generation was not exercised against the live API during this rebuild**, because no Anthropic API key was available. All four Claude call paths (streaming answers, structured plans, structured overviews, the tool loop) were checked against the installed SDK, reach the API, and return a clean authentication error with a dummy key. Their behavior is covered by tests using a fake client. Set `ANTHROPIC_API_KEY` and ask a question in the sample workspace to verify end to end.
- No OCR: scanned PDFs without a text layer are rejected with a message saying so.
- The rate limiter is in-process. With several API replicas, move it to Redis or the gateway.
- Single-user workspaces only: no teams, sharing or SSO yet. No email verification or password reset (they need an email provider).
- Retrieval uses a small local embedding model. recall@3 is 0.75 on the sample eval; a hosted embedding model or a reranker would raise it.

## Project layout

```
backend/
  app/
    api/            auth, documents, threads (SSE), briefs, account
    services/       ingest, embeddings, retrieval, llm, answer, enrich, agent, worker, library
    sample_docs/    fictional documents for the sample workspace
    models.py, security.py, config.py, main.py
  migrations/       Alembic
  tests/
frontend/
  src/
    pages/          Landing, Auth, Ask, Library, DocumentDetail, Briefs, BriefDetail, Settings
    components/     AppShell, SourcePanel, ui
    lib/            api client + SSE parser, markdown renderer, auth hooks
  e2e/              Playwright
docs/PRODUCT.md     discovery, strategy, technical plan
```
