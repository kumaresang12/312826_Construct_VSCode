"""
Adaptive agents endpoints — thin HTTP layer over services.adaptive_agents.

POST /v1/adaptive-agents/create              — create agent from config
POST /v1/adaptive-agents/create-from-agentcard — create agent from A2A AgentCard
POST /v1/adaptive-agents/build               — build agent Docker image (future)
POST /v1/adaptive-agents/deploy              — deploy agent to runtime (future)
POST /v1/adaptive-agents/test                — test agent functionality (future)
"""

import logging
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from services.adaptive_agents import builder, models, transformer

logger = logging.getLogger(__name__)

router = APIRouter()


class CreateFromAgentCardRequest(BaseModel):
    """Request to create an agent from an A2A AgentCard."""
    agent_card: dict[str, Any]
    overwrite: bool = False


@router.post("/create", response_model=models.CreateAgentResponse, status_code=201)
async def create_agent(request: models.CreateAgentRequest) -> models.CreateAgentResponse:
    """Create a new adaptive agent from configuration.
    
    Called by Integration Hub after generating AgentCard.
    Generates agent folder structure, renders templates, and prepares for deployment.
    """
    try:
        result = builder.create_agent(
            config=request.config,
            overwrite=request.overwrite
        )
        return models.CreateAgentResponse(**result)
    except ValueError as e:
        logger.error(f"Invalid agent configuration: {e}")
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        logger.error(f"Agent creation failed: {e}")
        # Check if it's a conflict error (folder exists)
        if "already exists" in str(e):
            raise HTTPException(status_code=409, detail=str(e)) from e
        raise HTTPException(status_code=500, detail=str(e)) from e
    except Exception as e:
        logger.exception("Unexpected error creating agent")
        raise HTTPException(
            status_code=500,
            detail=f"Unexpected error: {str(e)}"
        ) from e


@router.post("/create-from-agentcard", response_model=models.CreateAgentResponse, status_code=201)
async def create_agent_from_agentcard(
    request: CreateFromAgentCardRequest
) -> models.CreateAgentResponse:
    """Create an agent from an A2A AgentCard structure.
    
    Called by Integration Hub after user configures adaptive agent in admin panel.
    Transforms AgentCard to builder config format and creates the agent.
    """
    try:
        # Transform AgentCard to CreateAgentRequest format
        create_request = transformer.agentcard_to_create_request(
            agent_card=request.agent_card
        )
        
        # Call builder to generate agent (use overwrite from HTTP request, not AgentCard)
        result = builder.create_agent(
            config=create_request["config"],
            overwrite=request.overwrite
        )
        
        agent_id = result.get("agent_id", "unknown")
        logger.info(f"✅ Agent created from AgentCard: {agent_id}")
        
        return models.CreateAgentResponse(**result)
    except ValueError as e:
        logger.error(f"Invalid AgentCard structure: {e}")
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        logger.error(f"Agent creation failed: {e}")
        if "already exists" in str(e):
            raise HTTPException(status_code=409, detail=str(e)) from e
        raise HTTPException(status_code=500, detail=str(e)) from e
    except Exception as e:
        logger.exception("Unexpected error creating agent from AgentCard")
        raise HTTPException(
            status_code=500,
            detail=f"Unexpected error: {str(e)}"
        ) from e


@router.post("/build", response_model=models.BuildAgentResponse, status_code=202)
async def build_agent(request: models.BuildAgentRequest) -> models.BuildAgentResponse:
    """Build Docker image for an agent (placeholder for future implementation)."""
    raise HTTPException(
        status_code=501,
        detail="Agent build endpoint not yet implemented. Use 'docker compose build' manually."
    )


@router.post("/deploy", response_model=models.DeployAgentResponse, status_code=202)
async def deploy_agent(request: models.DeployAgentRequest) -> models.DeployAgentResponse:
    """Deploy an agent to the runtime environment (placeholder for future implementation)."""
    raise HTTPException(
        status_code=501,
        detail="Agent deploy endpoint not yet implemented. Use 'docker compose up' manually."
    )


@router.post("/test", response_model=models.TestAgentResponse)
async def test_agent(request: models.TestAgentRequest) -> models.TestAgentResponse:
    """Test agent functionality (placeholder for future implementation)."""
    raise HTTPException(
        status_code=501,
        detail="Agent test endpoint not yet implemented."
    )
