import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import account, auth, briefs, documents, threads
from app.config import get_settings
from app.security import CSRF_HEADER
from app.services.worker import Worker

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    settings.check_production()
    settings.storage_dir.mkdir(parents=True, exist_ok=True)
    worker = Worker() if settings.run_worker else None
    if worker:
        worker.start()
    yield
    if worker:
        worker.stop()


app = FastAPI(title="Recall API", version="2.0.0", lifespan=lifespan)


@app.middleware("http")
async def csrf_and_headers(request: Request, call_next):
    # CSRF: state-changing requests must carry a custom header. Browsers can't add one
    # cross-site without a CORS preflight, which only our allowed origins pass.
    if request.method not in SAFE_METHODS and request.url.path.startswith("/api") and \
            request.headers.get(CSRF_HEADER) != "1":
        return JSONResponse({"detail": "Missing client header"}, status_code=403)
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type", CSRF_HEADER],
)

for r in (auth.router, documents.router, threads.router, briefs.router, account.router):
    app.include_router(r)
