from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_SECRET = "dev-only-insecure-secret-change-me-0123456789"  # noqa: S105 (refused in production)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    env: str = "development"
    database_url: str = "postgresql+psycopg://recall:recall@localhost:54330/recall"
    secret_key: str = DEFAULT_SECRET
    cors_origins: list[str] = ["http://localhost:5173"]
    # "lax" works when the SPA and API share a site (dev proxy, same domain).
    # Use "none" (+ HTTPS) when the frontend is hosted on a different site.
    cookie_samesite: str = "lax"
    cookie_secure: bool = False
    session_days: int = 7

    storage_dir: Path = Path("storage")
    max_upload_mb: int = 20

    anthropic_api_key: str | None = None
    answer_model: str = "claude-opus-5-5"
    fast_model: str = "claude-haiku-5-5"
    embedding_model: str = "sentence-transformers/all-MiniLM-L6-v2"

    retrieval_k: int = 8
    demo_ttl_hours: int = 24
    run_worker: bool = True

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _split(cls, v):
        return [o.strip() for o in v.split(",") if o.strip()] if isinstance(v, str) else v

    @property
    def ai_enabled(self) -> bool:
        return bool(self.anthropic_api_key)

    def check_production(self) -> None:
        if self.env == "production":
            if self.secret_key == DEFAULT_SECRET or len(self.secret_key) < 32:
                raise RuntimeError("SECRET_KEY must be set to a random value of 32+ chars in production")
            if not self.cookie_secure:
                raise RuntimeError("COOKIE_SECURE must be true in production")


@lru_cache
def get_settings() -> Settings:
    return Settings()
