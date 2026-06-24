"""
Build Service - Handles Docker image builds for adaptive agents.

This service is called by ASL but runs as a separate process/container.
It ensures ASL never touches agent code on disk - maintaining strict isolation.

Architecture:
- ASL calls POST /build with agent_id
- This service downloads from S3 to its own /tmp
- Runs docker build + push
- Returns result to ASL
"""

import base64
import logging
import os
import shlex
import subprocess
import tarfile
import tempfile
from pathlib import Path

import boto3
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)

app = FastAPI(title="Adaptive Agent Build Service", version="0.1.0")


class BuildRequest(BaseModel):
    """Request to build an adaptive agent Docker image."""
    agent_id: str = Field(description="Agent ID")
    image_ref: str = Field(description="Full image reference (registry/repo:tag)")
    s3_bucket: str = Field(description="S3 bucket containing agent code")
    s3_key: str = Field(description="S3 key to context.tar.gz")


class BuildResponse(BaseModel):
    """Response from a successful build."""
    image_ref: str = Field(description="Full image reference that was built")
    build_id: str = Field(description="Build ID extracted from tag")
    build_output: str = Field(description="Combined build and push output")


# ── Build command configuration ─────────────────────────────────────────────
# Controlled entirely via environment variables — no code changes needed.
#
# BUILD_CMD_TEMPLATE : command to build the image.
#                      Placeholders: {image_ref}  {build_context}  {s3_bucket}  {s3_key}
# PUSH_CMD_TEMPLATE  : command to push the image.
#                      Placeholder:  {image_ref}
#                      Set to empty string when the build command already pushes.
#
# Defaults (set in .env for local dev, overridden in K8s ConfigMap/env for production):
#   BUILD_CMD_TEMPLATE=docker build -t {image_ref} {build_context}
#   PUSH_CMD_TEMPLATE=docker push {image_ref}
BUILD_CMD_TEMPLATE = os.environ["BUILD_CMD_TEMPLATE"]
PUSH_CMD_TEMPLATE = os.environ["PUSH_CMD_TEMPLATE"]


def _run_build_cmd(image_ref: str, build_context: str, s3_bucket: str, s3_key: str) -> str:
    cmd = BUILD_CMD_TEMPLATE.format(
        image_ref=image_ref,
        build_context=build_context,
        s3_bucket=s3_bucket,
        s3_key=s3_key,
    )
    logger.info(f"[BUILD] Build command: {cmd}")
    result = subprocess.run(shlex.split(cmd), capture_output=True, text=True, timeout=600)
    if result.returncode != 0:
        logger.error(f"[BUILD] ❌ Build failed:\n{result.stderr}")
        # Include stdout too — docker build sends layer output (e.g. pytest results) to stdout
        raise RuntimeError(f"Build failed: {result.stdout}\n{result.stderr}")
    logger.info("[BUILD] ✅ Build completed")
    return f"{result.stdout}\n{result.stderr}"


def _run_push_cmd(image_ref: str) -> str:
    if not PUSH_CMD_TEMPLATE.strip():
        logger.info("[BUILD] PUSH_CMD_TEMPLATE is empty — push was handled by build command")
        return ""
    cmd = PUSH_CMD_TEMPLATE.format(image_ref=image_ref)
    logger.info(f"[BUILD] Push command: {cmd}")
    result = subprocess.run(shlex.split(cmd), capture_output=True, text=True, timeout=600)
    if result.returncode != 0:
        logger.error(f"[BUILD] ❌ Push failed:\n{result.stderr}")
        raise RuntimeError(f"Push failed: {result.stderr}")
    logger.info("[BUILD] ✅ Push completed")
    return f"{result.stdout}\n{result.stderr}"


def is_local_registry(image_ref: str) -> bool:
    """Check if using local registry (localhost:5000) vs remote (ECR)."""
    return image_ref.startswith("localhost:5000") or image_ref.startswith("127.0.0.1:5000")


def authenticate_ecr():
    """Authenticate Docker to AWS ECR."""
    try:
        aws_region = os.getenv("AWS_REGION", "us-east-1")
        ecr_client = boto3.client("ecr", region_name=aws_region)
        
        logger.info("[ECR_AUTH] Getting ECR authorization token...")
        auth_response = ecr_client.get_authorization_token()
        
        auth_data = auth_response["authorizationData"][0]
        token = auth_data["authorizationToken"]
        endpoint = auth_data["proxyEndpoint"]
        
        # Decode token (base64 encoded "AWS:password")
        decoded = base64.b64decode(token).decode()
        username, password = decoded.split(":", 1)
        
        logger.info(f"[ECR_AUTH] Logging in to {endpoint}")
        
        # Docker login
        result = subprocess.run(
            ["docker", "login", "--username", username, "--password-stdin", endpoint],
            input=password,
            text=True,
            capture_output=True,
            check=True
        )
        
        logger.info("[ECR_AUTH] ✅ ECR authentication successful")
        return result.stdout
        
    except subprocess.CalledProcessError as e:
        logger.error(f"[ECR_AUTH] ❌ Docker login failed: {e.stderr}")
        raise RuntimeError(f"ECR authentication failed: {e.stderr}")
    except Exception as e:
        logger.error(f"[ECR_AUTH] ❌ Failed to authenticate to ECR: {e}")
        raise RuntimeError(f"ECR authentication failed: {e}")


@app.get("/health")
async def health_check():
    """Health check endpoint."""
    return {"status": "healthy", "service": "build-service"}


@app.post("/build", response_model=BuildResponse)
async def build_agent(request: BuildRequest):
    """
    Build a Docker image for an adaptive agent.
    
    CRITICAL: This runs in a separate process/container from ASL.
    ASL never downloads code - only this service does.
    
    Process:
    1. Download agent code from S3 (to THIS service's /tmp, not ASL's)
    2. Extract to temporary directory
    3. Run docker build
    4. Authenticate to ECR (if remote registry)
    5. Push image to registry
    6. Clean up temporary files (auto-cleanup via tempfile)
    """
    logger.info(f"[BUILD] Received build request for agent_id={request.agent_id}")
    logger.info(f"[BUILD] Image ref: {request.image_ref}")
    logger.info(f"[BUILD] S3 source: s3://{request.s3_bucket}/{request.s3_key}")
    
    s3_client = boto3.client("s3", region_name=os.getenv("AWS_REGION", "us-east-1"))
    
    # Use temporary directory that auto-cleans on exit
    with tempfile.TemporaryDirectory() as tmpdir:
        try:
            # Step 1: Download from S3
            tar_path = Path(tmpdir) / "context.tar.gz"
            logger.info(f"[BUILD] Downloading from S3 to {tar_path}")
            
            s3_client.download_file(
                Bucket=request.s3_bucket,
                Key=request.s3_key,
                Filename=str(tar_path)
            )
            
            logger.info(f"[BUILD] ✅ Downloaded {tar_path.stat().st_size} bytes")
            
            # Step 2: Extract tarball
            logger.info(f"[BUILD] Extracting tarball to {tmpdir}")
            
            with tarfile.open(tar_path, "r:gz") as tar:
                tar.extractall(tmpdir)
            
            # Tarball contains {agent_id}/ directory, find it
            extracted_dirs = [d for d in Path(tmpdir).iterdir() if d.is_dir()]
            if not extracted_dirs:
                raise ValueError(f"No directory found in extracted tarball")
            
            build_context = extracted_dirs[0]  # Should be {agent_id}/
            logger.info(f"[BUILD] Build context: {build_context.name}")
            
            # Verify Dockerfile exists in build context
            dockerfile_path = build_context / "Dockerfile"
            if not dockerfile_path.exists():
                raise ValueError(f"Dockerfile not found in {build_context.name}/")
            
            logger.info(f"[BUILD] ✅ Extracted tarball, Dockerfile found")
            
            # Step 3: Authenticate to ECR if needed
            auth_output = ""
            if not is_local_registry(request.image_ref):
                logger.info("[BUILD] Remote registry detected, authenticating to ECR")
                auth_output = authenticate_ecr()
            else:
                logger.info("[BUILD] Local registry, skipping ECR auth")

            # Step 4: Build (and optionally push) via configured command / script
            logger.info(f"[BUILD] Starting build for {request.image_ref}")
            build_output = _run_build_cmd(
                image_ref=request.image_ref,
                build_context=str(build_context),
                s3_bucket=request.s3_bucket,
                s3_key=request.s3_key,
            )

            # Step 5: Push (skipped when build cmd/script already pushed)
            push_output = _run_push_cmd(request.image_ref)

            # Extract build_id from tag
            build_id = request.image_ref.split(":")[-1] if ":" in request.image_ref else "latest"

            # Combine all output for debugging
            combined_output = (
                "=== BUILD OUTPUT ===\n"
                f"{build_output}\n"
                "=== AUTH OUTPUT ===\n"
                f"{auth_output}\n"
                "=== PUSH OUTPUT ===\n"
                f"{push_output}"
            )
            
            logger.info(f"[BUILD] ✅ Build complete: {request.image_ref}")
            
            return BuildResponse(
                image_ref=request.image_ref,
                build_id=build_id,
                build_output=combined_output
            )
            
        except subprocess.TimeoutExpired as e:
            logger.error(f"[BUILD] ❌ Build timed out after {e.timeout} seconds")
            raise HTTPException(
                status_code=504,
                detail=f"Build timed out after {e.timeout} seconds"
            )
        except Exception as e:
            logger.error(f"[BUILD] ❌ Build failed: {e}", exc_info=True)
            raise HTTPException(
                status_code=500,
                detail=f"Build failed: {str(e)}"
            )


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
