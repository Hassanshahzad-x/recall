"""Retrieval quality eval over the bundled sample workspace, using the real embedding model.

Run with:  uv run pytest -m eval -s
Prints recall@3, recall@5 and MRR. Each case names the document and a phrase that must
appear in one of the top-k chunks.
"""

import pytest

from app.config import get_settings
from app.services.embeddings import FastEmbedder, set_embedder
from tests.conftest import drain

CASES = [
    ("How much notice do we need to give to stop the Cloudline contract from renewing?",
     "Cloudline_Master_Services_Agreement", "(90) days"),
    ("What uptime does Cloudline guarantee?", "Cloudline_Master_Services_Agreement", "99.9%"),
    ("How quickly must vendors tell us about a security breach?", "Information_Security_Policy", "(24) hours"),
    ("What is the liability cap in the Freightway pilot?", "Freightway_Pilot_Agreement", "250,000"),
    ("What was ARR last quarter?", "Q3_2026_Operating_Review", "18.4"),
    ("When do we need to decide on Cloudline?", "Q3_2026_Operating_Review", "December 31, 2026"),
    ("Can we exit the Freightway pilot early?", "Freightway_Pilot_Agreement", "(30) days"),
    ("What does NAC do?", "Information_Security_Policy", "NAC"),
]


@pytest.mark.eval
def test_sample_workspace_recall(client):
    set_embedder(FastEmbedder(get_settings().embedding_model))
    assert client.post("/api/auth/demo").status_code == 201
    drain()
    docs = {d["filename"].removesuffix(".md"): d["id"] for d in client.get("/api/documents").json()["items"]}

    ranks = []  # 1-based rank of the first relevant chunk, or None
    for question, doc, phrase in CASES:
        hits = client.get("/api/search", params={"q": question}).json()
        rank = next((i for i, h in enumerate(hits, 1) if h["document_id"] == docs[doc] and phrase in h["text"]), None)
        ranks.append(rank)
        if rank is None or rank > 3:
            print(f"  rank={rank}: {question}")

    def recall(k: int) -> float:
        return sum(1 for r in ranks if r and r <= k) / len(CASES)

    mrr = sum(1 / r for r in ranks if r) / len(CASES)
    print(f"\nrecall@3={recall(3):.2f} recall@5={recall(5):.2f} MRR={mrr:.2f}")
    # Answers are generated from the top 8 chunks, so @5 is the bar that matters for the product.
    assert recall(5) >= 0.85
