from __future__ import annotations

import hmac
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .config import load_or_create_config
from .routers import feedback, health, score, sync
from .state import AppRuntime, build_runtime


def create_app(data_dir: str | Path | None = None, *, lazy: bool = False) -> FastAPI:
    runtime_holder: dict[str, AppRuntime | None] = {"runtime": None}

    def ensure_runtime() -> AppRuntime:
        rt = runtime_holder["runtime"]
        if rt is None:
            config = load_or_create_config(data_dir_override=data_dir)
            rt = build_runtime(config)
            runtime_holder["runtime"] = rt
        return rt

    if not lazy:
        ensure_runtime()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        rt = ensure_runtime()
        app.state.runtime = rt
        cfg = rt.config
        print(
            f"[zhihu-curator-server] Ready on http://{cfg.host}:{cfg.port} | "
            f"embedder={rt.embedder.backend_name} | data_dir={cfg.data_dir}"
        )
        print(f"[zhihu-curator-server] Bearer token stored in {cfg.data_dir / 'config.json'}")
        yield
        rt.db.close()

    app = FastAPI(
        title="Zhihu Curator Local Server",
        version="2.0.0",
        lifespan=lifespan,
    )
    if runtime_holder["runtime"] is not None:
        app.state.runtime = runtime_holder["runtime"]

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def bearer_auth_middleware(request: Request, call_next):
        if request.method == "OPTIONS" or request.url.path in ("/v1/health", "/docs", "/openapi.json"):
            return await call_next(request)
        rt = ensure_runtime()
        request.app.state.runtime = rt
        auth = request.headers.get("authorization", "")
        expected = f"Bearer {rt.config.token}"
        if not hmac.compare_digest(auth, expected):
            return JSONResponse(status_code=401, content={"detail": "Invalid or missing Bearer token"})
        return await call_next(request)

    app.include_router(health.router)
    app.include_router(score.router)
    app.include_router(feedback.router)
    app.include_router(sync.router)
    return app


app = create_app(lazy=True)
