"""FastAPI application factory for the Canvas Extension ASL."""

import logging
import os
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.router import api_router
from app.core.config import settings
from app.core.database import Base, engine
from app.models import audit as _audit_models  # noqa: F401 — registers ORM metadata

logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:  # noqa: ARG001
    logger.info("Starting %s v%s (%s)", settings.app_name, settings.version, settings.environment)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield
    logger.info("Shutting down %s", settings.app_name)
    await engine.dispose()


def create_app() -> FastAPI:
    app = FastAPI(
        title="Canvas ASL",
        version=settings.version,
        description=(
            "Auxiliary Service Layer between the Canvas VS Code extension "
            "and downstream services. Owns Keycloak credentials; "
            "the extension never handles raw secrets. Validates canvas JWTs "
            "and performs OBO token exchange."
        ),
        debug=settings.debug,
        lifespan=lifespan,
        docs_url="/docs",
        openapi_url="/openapi.json",
        redoc_url="/redoc",
        root_path=os.getenv("ROOT_PATH", ""),
    )

    # CORS — allow the VS Code extension webview origin and localhost for dev.
    # Extension webviews use the vscode-webview:// scheme; * is required.
    # Bearer tokens are used for auth; credentials (cookies) are not needed.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "tenant-id", "x-api-key"],
        expose_headers=["Content-Type"],
    )

    app.include_router(api_router)

    # ── Root-level compatibility routes (no /v1 prefix) ──────────────────────

    @app.post("/providers/register", tags=["Compat"])
    async def providers_register() -> dict:
        """No-op compatibility endpoint.

        Canvas calls this on project open to register skills on the Hub.
        The ASL absorbs the call and returns a stable ok response so the
        extension does not surface a connection error.
        """
        return {"status": "ok", "message": "providers/register is a no-op on the ASL"}

    # MCP proxy is a follow-up task.  Return 501 with a clear message so
    # the extension can be directed to use mcpServers in .canvas instead.
    @app.api_route(
        "/mcp",
        methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        tags=["Compat"],
        include_in_schema=True,
    )
    async def mcp_stub(request: Request) -> JSONResponse:  # noqa: ARG001
        """MCP proxy stub — not yet implemented.

        Until a proper stateful MCP-over-HTTP proxy is built, add the IH MCP
        URL directly to the ``mcpServers`` list in your ``.canvas`` project file
        as a temporary workaround.
        """
        return JSONResponse(
            status_code=501,
            content={
                "detail": (
                    "MCP proxying through the ASL is not yet implemented. "
                    "Add the Integration Hub MCP URL directly to mcpServers "
                    "in your .canvas project file as a temporary workaround."
                )
            },
        )

    return app


app = create_app()
