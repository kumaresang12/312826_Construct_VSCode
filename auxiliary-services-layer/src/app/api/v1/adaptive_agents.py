"""
Adaptive agents endpoints — thin HTTP layer over services.adaptive_agents.

POST /v1/adaptive-agents/create              — create agent from config
POST /v1/adaptive-agents/create-from-agentcard — create agent from A2A AgentCard
POST /v1/adaptive-agents/build               — build agent Docker image (future)
POST /v1/adaptive-agents/deploy              — deploy agent to runtime (future)
POST /v1/adaptive-agents/test                — test agent functionality (future)
POST /v1/adaptive-agents/download-extract    — download + extract agent tarball from S3
"""

import logging

from fastapi import APIRouter, Depends, HTTPException

from services.adaptive_agents import builder, models, transformer
from services.file_uploads import s3_service
from services.keycloak.dependency import TokenClaims, get_token_claims

logger = logging.getLogger(__name__)


def _parse_dotenv(content: str) -> dict[str, str]:
    """Parse .env file content into a dict, skipping comments and blank/empty values."""
    result: dict[str, str] = {}
    for line in content.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            continue
        key, _, value = line.partition("=")
        if key.strip() and value.strip():
            result[key.strip()] = value.strip()
    return result

router = APIRouter()


@router.post("/create", response_model=models.CreateAgentResponse, status_code=201)
async def create_agent(
    request: models.CreateAgentRequest,
    token_claims: TokenClaims = Depends(get_token_claims),
) -> models.CreateAgentResponse:
    """Create a new adaptive agent from configuration.

    Called by Integration Hub after generating AgentCard.
    Generates agent folder structure, renders templates, and prepares for deployment.
    """
    try:
        logger.info("[CREATE] Incoming request body: %s", request.model_dump_json(indent=2))
        result = builder.create_agent(
            config=request.config,
            overwrite=request.overwrite,
            store_s3=request.store_s3,
            user_id=token_claims.user_id,
            in_memory_rendering=request.in_memory_rendering,
            agent_framework=request.agent_framework,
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
    request: models.CreateFromAgentCardRequest,
    token_claims: TokenClaims = Depends(get_token_claims),
) -> models.CreateAgentResponse:
    """Create an agent from an A2A AgentCard structure.
    
    Called by Integration Hub after user configures adaptive agent in admin panel.
    Transforms AgentCard to builder config format and creates the agent.
    """
    try:
        logger.info("[CREATE-FROM-AGENTCARD] Incoming request body: %s", request.model_dump_json(indent=2))
        # Log received runtime_secrets (without revealing actual values)
        runtime_secrets = request.agent_card.get("runtime_secrets", {})
        if runtime_secrets:
            secret_keys = list(runtime_secrets.keys())
            logger.info(f"Received runtime_secrets with keys: {secret_keys}")
        else:
            logger.warning("No runtime_secrets provided in AgentCard - agent may not be runnable")
        
        # Transform AgentCard to CreateAgentRequest format
        create_request = transformer.agentcard_to_create_request(
            agent_card=request.agent_card
        )
        
        # Call builder to generate agent (use overwrite/store_s3/user_id from HTTP request, not AgentCard)
        result = builder.create_agent(
            config=create_request["config"],
            overwrite=request.overwrite,
            store_s3=request.store_s3,
            user_id=token_claims.user_id,
            in_memory_rendering=request.in_memory_rendering,
            agent_framework=request.agent_framework,
        )
        
        logger.info(f"✅ Agent created from AgentCard: {result.get('output_folder', 'unknown')}")
        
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
async def build_agent(
    request: models.BuildAgentRequest,
    token_claims: TokenClaims = Depends(get_token_claims),
) -> models.BuildAgentResponse:
    """Build Docker image for an agent via Build Service.
    
    CRITICAL ISOLATION: ASL never touches agent code on disk.
    All build operations happen in a separate Build Service process/container.
    
    Prerequisites:
    - Agent code must already exist in S3 (from /create endpoint)
    - S3 path: {s3_agent_prefix}/{user_id}/{agent_id}.tar.gz
    - Build Service must be running (see auxiliary-services-layer/build-service/)
    - Docker daemon must be accessible to Build Service
    
    The build process:
    1. ASL generates build_id and constructs image reference
    2. ASL calls Build Service via HTTP POST /build
    3. Build Service downloads code from S3 to its own /tmp
    4. Build Service runs docker build + push
    5. Build Service returns result to ASL
    6. ASL returns result to caller
    
    This ensures ASL never downloads or interacts with agent code files.
    """
    try:
        result = await builder.build_agent_via_service(
            agent_id=request.agent_id,
            user_id=token_claims.user_id
        )
        return models.BuildAgentResponse(**result)
    except ValueError as e:
        logger.error(f"Invalid build request: {e}")
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        logger.error(f"Build failed: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e
    except Exception as e:
        logger.exception("Unexpected error building agent")
        raise HTTPException(
            status_code=500,
            detail=f"Unexpected error: {str(e)}"
        ) from e


@router.post("/deploy", response_model=models.DeployAgentResponse, status_code=200)
async def deploy_agent(
    request: models.DeployAgentRequest,
    token_claims: TokenClaims = Depends(get_token_claims),
) -> models.DeployAgentResponse:
    """Deploy an agent to a Kubernetes cluster.

    Starting point: image_name is the full image reference produced by the
    /build endpoint (stored in local registry or ECR).  No agent code is read
    from disk — all config comes from the request payload.

    The deployment process:
    1. Verifies kubectl can reach the cluster
    2. Creates namespace (adaptive-agents by default)
    3. Creates ConfigMap from env_config (non-secret config)
    4. Creates Secret from runtime_secrets (credentials)
    5. Creates Kubernetes Deployment
    6. Creates Kubernetes Service (ClusterIP)
    7. For EKS (DEPLOY_MODE=eks): creates ALB Ingress for public access
    8. Waits for pod to be ready
    9. Registers agent with LiteLLM proxy
    10. Returns deployment information
    """
    try:
        # If the caller didn't supply runtime_secrets or env_config, fetch them from the .env
        # stored in S3 at create time — the agent needs LLM_MODEL (and possibly
        # API keys) to start up, and re-sending them every deploy call is bad UX.
        runtime_secrets = request.runtime_secrets
        env_config = request.env_config
        if not runtime_secrets or not env_config:
            try:
                files, _ = s3_service.download_and_extract_agent_tarball(
                    agent_id=request.agent_id,
                    user_id=token_claims.user_id,
                )
                if ".env" in files:
                    env_vars = _parse_dotenv(files[".env"])
                    # Use env_vars for both runtime_secrets and env_config if not provided by caller
                    if not runtime_secrets:
                        runtime_secrets = env_vars
                    if not env_config:
                        env_config = env_vars
                    logger.info(
                        "Loaded env config from S3 .env for agent '%s' (keys: %s)",
                        request.agent_id,
                        list(env_vars.keys()),
                    )
            except RuntimeError as exc:
                logger.warning(
                    "Could not load .env from S3 for agent '%s': %s — deploying without config",
                    request.agent_id,
                    exc,
                )

        result = await builder.deploy_agent_via_service(
            agent_id=request.agent_id,
            image_name=request.image_name,
            namespace=request.namespace,
            deploy_mode=request.deploy_mode,
            runtime_secrets=runtime_secrets,
            env_config=env_config,
            register_to_litellm=request.register_to_litellm,
            litellm_url=request.litellm_url,
            litellm_api_key=request.litellm_api_key,
            litellm_model_name=request.litellm_model_name,
            agent_public_url=request.agent_public_url,
            health_timeout=request.health_timeout,
        )
        return models.DeployAgentResponse(**result)
    except ValueError as e:
        logger.error(f"Invalid deploy request: {e}")
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        logger.error(f"Deployment failed: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e
    except Exception as e:
        logger.exception("Unexpected error deploying agent")
        raise HTTPException(
            status_code=500,
            detail=f"Unexpected error: {str(e)}"
        ) from e


@router.post("/test", response_model=models.TestAgentResponse)
async def test_agent(request: models.TestAgentRequest) -> models.TestAgentResponse:
    """Test agent functionality by sending an A2A JSON-RPC message to its public URL."""
    try:
        result = await builder.test_agent(
            agent_url=request.agent_url,
            test_message=request.test_message,
            timeout=request.timeout
        )
        return models.TestAgentResponse(**result)
    except ValueError as e:
        logger.error(f"Invalid test request: {e}")
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        logger.error(f"Test failed: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e
    except Exception as e:
        logger.exception("Unexpected error testing agent")
        raise HTTPException(
            status_code=500,
            detail=f"Unexpected error: {str(e)}"
        ) from e


@router.post("/download-extract", response_model=models.DownloadExtractResponse)
async def download_extract_agent_info(
    request: models.DownloadExtractRequest,
    token_claims: TokenClaims = Depends(get_token_claims),
) -> models.DownloadExtractResponse:
    """Download the agent tarball from S3 and return its extracted file contents.

    The user_id is resolved from the Bearer token so the caller (Construct FE)
    only needs to supply the agent_id.  The FE writes the returned files into
    the user's workspace under adaptive_agents/<agent_id>/.
    """
    try:
        files, agent_name = s3_service.download_and_extract_agent_tarball(
            agent_id=request.agent_id,
            user_id=token_claims.user_id,
        )
        return models.DownloadExtractResponse(
            agent_id=request.agent_id,
            agent_name=agent_name,
            files=files,
        )
    except RuntimeError as e:
        logger.error(f"Download/extract failed for agent '{request.agent_id}': {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e
    except Exception as e:
        logger.exception("Unexpected error downloading agent tarball")
        raise HTTPException(
            status_code=500,
            detail=f"Unexpected error: {str(e)}"
        ) from e
