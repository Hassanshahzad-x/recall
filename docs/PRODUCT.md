# Recall: discovery, product strategy and technical plan

This document records phases 1–3 of the rebuild: what the original project was, what it is becoming, and why the architecture looks the way it does.

## 1. Discovery: the original "Recaller AI"

**What it did.** Upload PDFs, ask a question, get an LLM answer drawn from the most similar text chunks.

**Original stack.** Flask + Flask-RESTful, PyPDF2, sentence-transformers `all-MiniLM-L6-v2`, a FAISS flat index pickled to disk, OpenAI SDK pointed at OpenRouter (free DeepSeek model). React (JSX) + Tailwind frontend built on a Lovable/shadcn template.

**What worked**
- The core idea: retrieval-augmented Q&A over your own documents.
- Local embeddings with `all-MiniLM-L6-v2`. Retrieval worked without paying for an embeddings API.
- A system prompt that told the model to answer only from context.

**What was broken or missing**
| Problem | Effect |
|---|---|
| No users or auth. One global index on disk | Every visitor saw and queried everyone's documents |
| `useEffect(() => refreshFiles())` on page load called `/refresh`, which deleted **all** uploads and indexes | Any page load wiped the whole knowledge base |
| `search.py` read `global_chunks.pkl` but ignored `global_sources.pkl` | Every source was reported as "global", so citations were impossible |
| UI accepted `.docx`/`.txt`, backend accepted only PDF | Uploads failed silently |
| Every upload or delete re-embedded the whole corpus. The model was reloaded on every call | O(corpus) cost per action, multi-second latency |
| Upload progress was a `setInterval` random number | Fake feedback |
| History page was hard-coded mock data. Answers lived only in React state | Nothing persisted |
| No page numbers, no source passages in the UI | Answers couldn't be checked |
| CORS pinned to one Netlify origin, `print` debugging, no tests, no migrations | Not operable |

**Worth keeping:** the RAG concept, local MiniLM embeddings (same model, now through ONNX `fastembed` instead of PyTorch), strict grounding instructions, multi-file drag-and-drop upload, the "Recall" name.

## 2. Product strategy

**The pain underneath.** People who work from document piles (contracts, policies, research, board packs) need answers they can **trust and verify**, fast. A chatbot that might be making things up is worse than useless to a lawyer, analyst or ops lead. They have to check every claim against the source anyway.

**Positioning.** *Recall is a research workspace that answers from your documents, and only your documents, with every claim linked to the passage it came from.*

**Users.** Consultants and analysts doing due diligence, legal/ops teams reviewing contracts and policies, founders and PMs digesting long reports, researchers.

**Differentiators (prioritized)**
1. **Verifiable answers.** Every sentence carries a citation chip. Clicking one opens the exact passage with document, page or section. Citation markers are checked on the server against the retrieved sources: invalid ones are dropped, and uncited claims lower the grounding score.
2. **Visible uncertainty.** Each answer gets a computed (not self-reported) grounding level: *Fully cited / Partly cited / Not cited / Not in your documents* (plus *Quoted passages* in no-key mode). "Not found" is a first-class answer.
3. **Research briefs (agentic).** Give an objective ("Compare liability and termination terms across our vendor contracts"). An agent drafts a research plan, **pauses for your approval and edits**, researches each question with its own search tool calls, then writes a cited brief with an explicit *gaps* section. It is checkpointed, resumable, and every step is logged.
4. **Document intelligence on ingest.** Auto summary, document type, key points, key dates and parties, and suggested questions, so a new upload is immediately useful.
5. **Hybrid retrieval.** Semantic (pgvector) + keyword (Postgres full-text) fused with reciprocal rank fusion. Catches exact terms like clause numbers and acronyms that pure embeddings miss.

**Explicitly not building (yet):** team workspaces and sharing, connectors (Drive/Notion), OCR for scanned PDFs, billing. All are real but secondary to trust in a single user's answers.

## 3. Technical plan

| Layer | Choice | Why |
|---|---|---|
| API | **FastAPI** (Python 3.12) | Replaces Flask-RESTful. Typed request/response models and SSE streaming |
| DB | **PostgreSQL 16 + pgvector** | One store for relational data, vectors (HNSW) and full-text (GIN tsvector). Replaces pickles and FAISS files |
| Migrations | **Alembic** | Reversible schema changes |
| Embeddings | **fastembed** `all-MiniLM-L6-v2` (384-d, ONNX) | Same model as the original, without the multi-GB PyTorch install. Runs locally with no key |
| LLM | **Anthropic Claude** (`claude-opus-5-5` for answers and agent work, `claude-haiku-5-5` for bulk ingest enrichment), both configurable | Structured outputs, tool use, streaming. Server-side refusal fallback enabled |
| Background work | In-process worker thread, jobs claimed with `FOR UPDATE SKIP LOCKED` and lease timeouts | Survives restarts, safe with several API replicas, no Redis or Celery to run |
| Agent orchestration | Explicit persisted state machine (`planning → awaiting_approval → researching → completed`), step-level checkpoints in Postgres, event log | Small, inspectable and resumable. LangGraph would add a large dependency for a four-state graph |
| Auth | Email + argon2 password hash, JWT in an httpOnly SameSite cookie, CSRF header check, per-route rate limits | No third-party auth credentials needed to run |
| Frontend | **React 18 + TypeScript + Vite**, Tailwind, TanStack Query, React Router, Sonner, lucide icons | Migrated from JSX. The unused template dependencies (~45 packages, including axios and every Radix primitive) are removed. Dialogs use the native `<dialog>` element; markdown is rendered by a 100-line renderer that builds React elements, never HTML |
| Tests | pytest against a real pgvector Postgres, Vitest + Testing Library, Playwright e2e | |

**No-key mode.** Without `ANTHROPIC_API_KEY`, everything except generation still works: upload, ingest, hybrid search, threads, and briefs with a hand-written plan. Answers become *extractive*: the top passages, clearly labeled as such. Nothing is mocked or presented as AI output.

**Data model**
```
users ─┬─< documents ─< chunks (embedding vector(384), tsv tsvector, page, heading)
       ├─< threads ─< messages (citations jsonb, grounding jsonb)
       ├─< briefs ─< brief_events          (agent state + trace)
       └─< audit_log                        (security-relevant actions)
```
Every row a user can reach is filtered by `user_id` in SQL. Agent tools inject `user_id` and document scope on the server and never take them from model arguments.

**Implementation sequence:** foundation (config, DB, migrations, auth) → ingest + retrieval → threads + streaming answers → enrichment → briefs agent → frontend rebuild → tests → demo data + docs.
