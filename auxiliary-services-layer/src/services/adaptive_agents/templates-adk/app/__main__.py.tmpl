import logging
import os
import sys

import uvicorn
from dotenv import load_dotenv
from fastapi import FastAPI

from a2a.server.request_handlers import DefaultRequestHandler
from a2a.server.routes import create_agent_card_routes, create_jsonrpc_routes
from a2a.server.tasks import InMemoryTaskStore
from a2a.types import (
    AgentCapabilities,
    AgentCard,
    AgentInterface,
    AgentProvider,
    AgentSkill,
)

from app import agent_config
from app.agent import ADKA2AAgent
from app.agent_executor import ADKA2AAgentExecutor


load_dotenv()

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


class MissingEnvironmentError(Exception):
    pass


def build_health_response() -> dict:
    missing_env = [
        name for name in agent_config.ENV_VARS_REQUIRED if not os.getenv(name)
    ]
    return {
        "status": "ok" if not missing_env else "degraded",
        "agent_id": agent_config.AGENT_ID,
        "agent_domain": agent_config.AGENT_DOMAIN,
        "agent_name": agent_config.AGENT_NAME,
        "agent_version": agent_config.AGENT_VERSION,
        "config_version": agent_config.CONFIG_VERSION,
        "template_version": agent_config.TEMPLATE_VERSION,
        "skills": [
            {"id": skill["id"], "name": skill["name"]}
            for skill in agent_config.SKILLS
        ],
        "server": {
            "bind_host": agent_config.BIND_HOST,
            "public_host": agent_config.PUBLIC_HOST,
            "port": agent_config.PORT,
        },
        "timeouts": {
            "llm_seconds": agent_config.LLM_TIMEOUT_SECONDS,
            "tool_seconds": agent_config.TOOL_TIMEOUT_SECONDS,
            "request_seconds": agent_config.REQUEST_TIMEOUT_SECONDS,
            "max_tool_call_rounds": agent_config.MAX_TOOL_CALL_ROUNDS,
        },
        "missing_environment": missing_env,
    }


def build_agent_card(host: str, port: int) -> AgentCard:
    base_url = f"http://{host}:{port}/"

    return AgentCard(
        name=agent_config.AGENT_NAME,
        description=agent_config.AGENT_DESCRIPTION,
        version=agent_config.AGENT_VERSION,
        provider=AgentProvider(
            organization=agent_config.PROVIDER_ORGANIZATION,
            url=agent_config.PROVIDER_URL,
        ),
        supported_interfaces=[
            AgentInterface(
                url=base_url,
                protocol_binding="JSONRPC",
                protocol_version="1.0",
            )
        ],
        default_input_modes=agent_config.A2A_INPUT_MODES,
        default_output_modes=agent_config.A2A_OUTPUT_MODES,
        capabilities=AgentCapabilities(
            streaming=agent_config.A2A_STREAMING,
            push_notifications=agent_config.A2A_PUSH_NOTIFICATIONS,
            extended_agent_card=False,
        ),
        security_schemes={},
        security_requirements=[],
        skills=[
            AgentSkill(
                id=skill["id"],
                name=skill["name"],
                description=skill["description"],
                tags=skill["tags"],
                examples=skill["examples"],
                input_modes=agent_config.A2A_INPUT_MODES,
                output_modes=agent_config.A2A_OUTPUT_MODES,
            )
            for skill in agent_config.SKILLS
        ],
    )


def build_app(host: str, port: int) -> FastAPI:
    agent_card = build_agent_card(host, port)
    request_handler = DefaultRequestHandler(
        agent_executor=ADKA2AAgentExecutor(),
        task_store=InMemoryTaskStore(),
        agent_card=agent_card,
    )

    app = FastAPI(title=agent_card.name)
    app.router.routes.extend(create_agent_card_routes(agent_card))
    app.router.routes.extend(
        create_jsonrpc_routes(
            request_handler=request_handler,
            rpc_url="/",
        )
    )

    @app.get("/health")
    async def health() -> dict:
        return build_health_response()

    return app


def validate_environment() -> None:
    missing = [
        name for name in agent_config.ENV_VARS_REQUIRED if not os.getenv(name)
    ]
    if missing:
        raise MissingEnvironmentError(
            "Missing required environment variables: " + ", ".join(missing)
        )


def main():
    bind_host = agent_config.BIND_HOST
    public_host = agent_config.PUBLIC_HOST
    port = agent_config.PORT

    try:
        validate_environment()
        uvicorn.run(
            build_app(public_host, port),
            host=bind_host,
            port=port,
        )

    except MissingEnvironmentError as e:
        logger.error(str(e))
        sys.exit(1)

    except Exception:
        logger.exception("Server startup failed")
        sys.exit(1)


if __name__ == "__main__":
    main()
