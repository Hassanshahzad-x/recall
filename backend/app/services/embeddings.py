"""Text embeddings. Local ONNX model by default, so retrieval works with no API key."""

import hashlib
import re
import threading
from typing import Protocol

import numpy as np

from app.config import get_settings
from app.models import EMBED_DIM


class Embedder(Protocol):
    def embed(self, texts: list[str]) -> list[list[float]]: ...


class FastEmbedder:
    """all-MiniLM-L6-v2 through fastembed: same model the original app used, minus PyTorch."""

    def __init__(self, model_name: str) -> None:
        self.model_name = model_name
        self._model = None
        self._lock = threading.Lock()

    def _load(self):
        with self._lock:
            if self._model is None:
                from fastembed import TextEmbedding

                self._model = TextEmbedding(self.model_name)
        return self._model

    def embed(self, texts: list[str]) -> list[list[float]]:
        vecs = self._load().embed(texts, batch_size=32)
        return [_normalize(np.asarray(v)) for v in vecs]


class HashEmbedder:
    """Deterministic bag-of-words hashing embedder.

    Used by the test suite so tests run offline and fast. Texts that share
    words get similar vectors, which is enough to test the retrieval logic.
    """

    def embed(self, texts: list[str]) -> list[list[float]]:
        out = []
        for t in texts:
            v = np.zeros(EMBED_DIM)
            for tok in re.findall(r"[a-z0-9]+", t.lower()):
                h = int(hashlib.md5(tok.encode(), usedforsecurity=False).hexdigest(), 16)
                v[h % EMBED_DIM] += 1.0
            out.append(_normalize(v))
        return out


def _normalize(v: np.ndarray) -> list[float]:
    n = float(np.linalg.norm(v))
    return (v / n if n else v).astype(float).tolist()


_embedder: Embedder | None = None


def get_embedder() -> Embedder:
    global _embedder
    if _embedder is None:
        _embedder = FastEmbedder(get_settings().embedding_model)
    return _embedder


def set_embedder(e: Embedder) -> None:
    global _embedder
    _embedder = e
