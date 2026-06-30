"""
Build Service - Handles Docker image builds for adaptive agents.

This service is called by ASL but runs as a separate process/container.
It ensures ASL never touches agent code on disk - maintaining strict isolation.

Architecture:
- ASL calls POST /build with agent_id
- This service delegates to the configured BuildBackend
- DockerBackend:      downloads from S3, builds locally via docker CLI (local dev)
- BuildKitJobBackend: spawns a Kubernetes Job running Buildkit (production)
- Returns result to ASL
"""

import base64
import logging
import os
import shlex
import subprocess
import tarfile
import tempfile
import time
from abc import ABC, abstractmethod
from pathlib import Path

import boto3
from botocore.config import Config
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

try:
    from dotenv import load_dotenv
except Exception:  # pragma: no cover - optional in some runtimes
    load_dotenv = None

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)

app = FastAPI(title="Adaptive Agent Build Service", version="0.1.0")

# ── Backend selection ─────────────────────────────────────────────────────────
# BUILD_MODE controls which build backend is used:
#   docker   — local docker build via CLI (default, local dev)
#   k8s-job  — spawns a Kubernetes Job running Buildkit (production)
BUILD_MODE = os.environ.get("BUILD_MODE", "docker")

# Load build-service local .env when running directly via uvicorn/python.
if load_dotenv is not None:
    load_dotenv()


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


# ── Build backends ────────────────────────────────────────────────────────────

class BuildBackend(ABC):
    @abstractmethod
    def build(self, agent_id: str, image_ref: str, s3_bucket: str, s3_key: str) -> str:
        """Build and push the agent image. Returns combined output string."""
        ...


class DockerBackend(BuildBackend):
    """
    Local docker build via CLI.
    Requires docker socket mount (/var/run/docker.sock).
    Downloads the agent tarball from S3, extracts it, and runs docker build + push.
    """

    def build(self, agent_id: str, image_ref: str, s3_bucket: str, s3_key: str) -> str:
        s3_client = _create_s3_client()
        logger.info(f"[BUILD] S3 client endpoint: {s3_client.meta.endpoint_url}")

        with tempfile.TemporaryDirectory() as tmpdir:
            # Step 1: Download from S3
            tar_path = Path(tmpdir) / "context.tar.gz"
            logger.info(f"[BUILD] Downloading s3://{s3_bucket}/{s3_key}")
            s3_client.download_file(Bucket=s3_bucket, Key=s3_key, Filename=str(tar_path))
            logger.info(f"[BUILD] ✅ Downloaded {tar_path.stat().st_size} bytes")

            # Step 2: Extract tarball
            with tarfile.open(tar_path, "r:gz") as tar:
                tar.extractall(tmpdir)

            extracted_dirs = [d for d in Path(tmpdir).iterdir() if d.is_dir()]
            if not extracted_dirs:
                raise ValueError("No directory found in extracted tarball")
            build_context = extracted_dirs[0]

            if not (build_context / "Dockerfile").exists():
                raise ValueError(f"Dockerfile not found in {build_context.name}/")
            logger.info(f"[BUILD] ✅ Extracted tarball, build context: {build_context.name}")

            # Step 3: ECR auth if needed
            auth_output = ""
            if not _is_local_registry(image_ref):
                logger.info("[BUILD] Remote registry detected, authenticating to ECR")
                auth_output = _authenticate_ecr()
            else:
                logger.info("[BUILD] Local registry, skipping ECR auth")

            # Step 4: Build
            build_cmd = f"docker build -t {image_ref} {build_context}"
            logger.info(f"[BUILD] Running: {build_cmd}")
            result = subprocess.run(shlex.split(build_cmd), capture_output=True, text=True, timeout=600)
            if result.returncode != 0:
                raise RuntimeError(f"Build failed: {result.stdout}\n{result.stderr}")
            build_output = f"{result.stdout}\n{result.stderr}"
            logger.info("[BUILD] ✅ Build completed")

            # Step 5: Push
            push_cmd = f"docker push {image_ref}"
            logger.info(f"[BUILD] Running: {push_cmd}")
            result = subprocess.run(shlex.split(push_cmd), capture_output=True, text=True, timeout=300)
            if result.returncode != 0:
                raise RuntimeError(f"Push failed: {result.stderr}")
            push_output = f"{result.stdout}\n{result.stderr}"
            logger.info("[BUILD] ✅ Push completed")

            return (
                "=== BUILD OUTPUT ===\n"
                f"{build_output}\n"
                "=== AUTH OUTPUT ===\n"
                f"{auth_output}\n"
                "=== PUSH OUTPUT ===\n"
                f"{push_output}"
            )


class BuildKitJobBackend(BuildBackend):
    """
    Spawns a Kubernetes Job running Buildkit to build and push the agent image.
    Buildkit fetches the build context directly from S3 — no local download needed.

    Required env vars (set via K8s ConfigMap):
      BUILDKIT_NAMESPACE        — namespace where build jobs run (default: agent-builds)
      BUILDKIT_SERVICE_ACCOUNT  — SA the build pod runs as (default: buildkit)
      BUILDKIT_IMAGE            — Buildkit image (default: moby/buildkit:latest)
      BUILDKIT_JOB_TIMEOUT      — max seconds to wait for job (default: 1800)
    """

    BUILDKIT_NAMESPACE = os.environ.get("BUILDKIT_NAMESPACE", "agent-builds")
    BUILDKIT_SERVICE_ACCOUNT = os.environ.get("BUILDKIT_SERVICE_ACCOUNT", "buildkit")
    BUILDKIT_IMAGE = os.environ.get("BUILDKIT_IMAGE", "moby/buildkit:latest")
    JOB_TIMEOUT = int(os.environ.get("BUILDKIT_JOB_TIMEOUT", "1800"))

    def build(self, agent_id: str, image_ref: str, s3_bucket: str, s3_key: str) -> str:
        from kubernetes import client, config  # lazy import — only needed in k8s-job mode
        config.load_incluster_config()
        batch_v1 = client.BatchV1Api()

        job_name = f"agent-build-{agent_id[:8]}-{int(time.time())}"
        logger.info(f"[BUILD] Creating K8s Job {job_name} in {self.BUILDKIT_NAMESPACE}")

        job = client.V1Job(
            metadata=client.V1ObjectMeta(
                name=job_name,
                namespace=self.BUILDKIT_NAMESPACE,
            ),
            spec=client.V1JobSpec(
                ttl_seconds_after_finished=3600,
                template=client.V1PodTemplateSpec(
                    spec=client.V1PodSpec(
                        service_account_name=self.BUILDKIT_SERVICE_ACCOUNT,
                        restart_policy="Never",
                        containers=[client.V1Container(
                            name="build",
                            image=self.BUILDKIT_IMAGE,
                            args=[
                                "build",
                                "--frontend", "dockerfile.v0",
                                "--opt", f"context=s3://{s3_bucket}/{s3_key}",
                                "--output", f"type=image,name={image_ref},push=true",
                            ],
                            security_context=client.V1SecurityContext(
                                seccomp_profile=client.V1SeccompProfile(type="Unconfined")
                            ),
                        )],
                    )
                ),
            ),
        )

        batch_v1.create_namespaced_job(namespace=self.BUILDKIT_NAMESPACE, body=job)
        logger.info(f"[BUILD] ✅ Job {job_name} created, polling for completion")

        deadline = time.time() + self.JOB_TIMEOUT
        while time.time() < deadline:
            status = batch_v1.read_namespaced_job(
                name=job_name, namespace=self.BUILDKIT_NAMESPACE
            ).status
            if status.succeeded:
                logger.info(f"[BUILD] ✅ Job {job_name} succeeded")
                return f"BuildKit job {job_name} completed successfully"
            if status.failed:
                raise RuntimeError(
                    f"BuildKit job {job_name} failed — check pod logs in namespace {self.BUILDKIT_NAMESPACE}"
                )
            time.sleep(5)

        raise RuntimeError(f"BuildKit job {job_name} timed out after {self.JOB_TIMEOUT}s")


def get_build_backend() -> BuildBackend:
    if BUILD_MODE == "k8s-job":
        logger.info("[BUILD] Using BuildKitJobBackend")
        return BuildKitJobBackend()
    logger.info("[BUILD] Using DockerBackend")
    return DockerBackend()


# ── Helpers ───────────────────────────────────────────────────────────────────

def _is_local_registry(image_ref: str) -> bool:
    return image_ref.startswith("localhost:5000") or image_ref.startswith("127.0.0.1:5000")


# Generated by GitHub Copilot
def _create_s3_client():
    """Create an S3 client honoring optional MinIO endpoint and static credentials from env."""
    region = os.getenv("AWS_REGION", "us-east-1")
    endpoint_url = os.getenv("S3_ENDPOINT_URL")
    access_key = os.getenv("AWS_ACCESS_KEY_ID")
    secret_key = os.getenv("AWS_SECRET_ACCESS_KEY")
    session_token = os.getenv("AWS_SESSION_TOKEN")

    client_kwargs = {
        "service_name": "s3",
        "region_name": region,
    }

    if endpoint_url:
        client_kwargs["endpoint_url"] = endpoint_url
        # MinIO works consistently with path-style addressing in local setups.
        client_kwargs["config"] = Config(s3={"addressing_style": "path"})

    if access_key and secret_key:
        client_kwargs["aws_access_key_id"] = access_key
        client_kwargs["aws_secret_access_key"] = secret_key
        if session_token:
            client_kwargs["aws_session_token"] = session_token

    return boto3.client(**client_kwargs)


def _authenticate_ecr() -> str:
    try:
        aws_region = os.getenv("AWS_REGION", "us-east-1")
        ecr_client = boto3.client("ecr", region_name=aws_region)
        logger.info("[ECR_AUTH] Getting ECR authorization token...")
        auth_response = ecr_client.get_authorization_token()
        auth_data = auth_response["authorizationData"][0]
        token = auth_data["authorizationToken"]
        endpoint = auth_data["proxyEndpoint"]
        decoded = base64.b64decode(token).decode()
        username, password = decoded.split(":", 1)
        logger.info(f"[ECR_AUTH] Logging in to {endpoint}")
        result = subprocess.run(
            ["docker", "login", "--username", username, "--password-stdin", endpoint],
            input=password,
            text=True,
            capture_output=True,
            check=True,
        )
        logger.info("[ECR_AUTH] ✅ ECR authentication successful")
        return result.stdout
    except subprocess.CalledProcessError as e:
        raise RuntimeError(f"ECR authentication failed: {e.stderr}")
    except Exception as e:
        raise RuntimeError(f"ECR authentication failed: {e}")


# ── Endpoints ─────────────────────────────────────────────────────────────────

@app.get("/health")
async def health_check():
    return {"status": "healthy", "service": "build-service"}


@app.post("/build", response_model=BuildResponse)
async def build_agent(request: BuildRequest):
    """
    Build a Docker image for an adaptive agent.

    CRITICAL: This runs in a separate process/container from ASL.
    ASL never downloads code — only this service does.
    """
    logger.info(f"[BUILD] Received build request for agent_id={request.agent_id}")
    logger.info(f"[BUILD] Image ref: {request.image_ref}")
    logger.info(f"[BUILD] S3 source: s3://{request.s3_bucket}/{request.s3_key}")
    logger.info(f"[BUILD] Backend: {BUILD_MODE}")

    try:
        backend = get_build_backend()
        build_output = backend.build(
            agent_id=request.agent_id,
            image_ref=request.image_ref,
            s3_bucket=request.s3_bucket,
            s3_key=request.s3_key,
        )
        build_id = request.image_ref.split(":")[-1] if ":" in request.image_ref else "latest"
        logger.info(f"[BUILD] ✅ Build complete: {request.image_ref}")
        return BuildResponse(
            image_ref=request.image_ref,
            build_id=build_id,
            build_output=build_output,
        )
    except subprocess.TimeoutExpired as e:
        logger.error(f"[BUILD] ❌ Build timed out after {e.timeout} seconds")
        raise HTTPException(status_code=504, detail=f"Build timed out after {e.timeout} seconds")
    except Exception as e:
        logger.error(f"[BUILD] ❌ Build failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Build failed: {str(e)}")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
