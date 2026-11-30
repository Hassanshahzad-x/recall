"""Hybrid retrieval: pgvector semantic search + Postgres full-text, fused with RRF."""

import uuid
from dataclasses import asdict, dataclass

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.services.embeddings import get_embedder

CANDIDATES = 40
RRF_K = 60

_SQL = """
WITH sem AS (
    SELECT c.id, 1 - (c.embedding <=> CAST(:qvec AS vector)) AS sim,
           row_number() OVER (ORDER BY c.embedding <=> CAST(:qvec AS vector)) AS r
    FROM chunks c
    WHERE c.user_id = :uid {doc_filter}
    ORDER BY c.embedding <=> CAST(:qvec AS vector)
    LIMIT :cand
),
q AS (
    -- OR the query terms: natural-language questions rarely contain every keyword verbatim
    SELECT to_tsquery('english', replace(plainto_tsquery('english', :qtext)::text, '&', '|')) AS tsq
),
kw AS (
    SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, q.tsq) DESC) AS r
    FROM chunks c, q
    WHERE c.user_id = :uid {doc_filter} AND q.tsq::text <> '' AND c.tsv @@ q.tsq
    ORDER BY ts_rank_cd(c.tsv, q.tsq) DESC
    LIMIT :cand
),
fused AS (
    SELECT id, sum(1.0 / (:rrfk + r)) AS score, bool_or(src = 'kw') AS keyword_match
    FROM (SELECT id, r, 'sem' AS src FROM sem UNION ALL SELECT id, r, 'kw' FROM kw) u
    GROUP BY id
)
SELECT c.id, c.document_id, d.title, c.page, c.heading, c.text, f.score, f.keyword_match,
       1 - (c.embedding <=> CAST(:qvec AS vector)) AS sim
FROM fused f
JOIN chunks c ON c.id = f.id
JOIN documents d ON d.id = c.document_id
ORDER BY f.score DESC
LIMIT :k
"""


@dataclass
class Hit:
    chunk_id: str
    document_id: str
    document_title: str
    page: int | None
    heading: str | None
    text: str
    score: float
    similarity: float
    keyword_match: bool

    def as_source(self, n: int) -> dict:
        return {"n": n, **asdict(self)}


def search(
    db: Session,
    user_id: uuid.UUID,
    query: str,
    document_ids: list[str] | None = None,
    k: int = 8,
) -> list[Hit]:
    """Search one user's chunks. `user_id` always comes from the session, never from input."""
    query = query.strip()[:2000]
    if not query:
        return []
    qvec = get_embedder().embed([query])[0]
    params: dict = {
        "uid": user_id,
        "qvec": str(qvec),
        "qtext": query,
        "cand": CANDIDATES,
        "rrfk": RRF_K,
        "k": k,
    }
    doc_filter = ""
    if document_ids:
        doc_filter = "AND c.document_id = ANY(CAST(:docs AS uuid[]))"
        params["docs"] = [str(uuid.UUID(str(d))) for d in document_ids]
    rows = db.execute(text(_SQL.format(doc_filter=doc_filter)), params).all()
    return [
        Hit(
            chunk_id=str(r.id),
            document_id=str(r.document_id),
            document_title=r.title,
            page=r.page,
            heading=r.heading,
            text=r.text,
            score=round(float(r.score), 5),
            similarity=round(float(r.sim), 4),
            keyword_match=bool(r.keyword_match),
        )
        for r in rows
    ]
