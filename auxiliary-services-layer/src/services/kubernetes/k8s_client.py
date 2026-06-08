"""Kubernetes client utilities for adaptive agent deployment.

This module provides functions for managing agent lifecycle in Kubernetes:
- Minikube Docker environment verification
- Kubernetes resource creation and management
- Pod status monitoring and port-forwarding
"""

import asyncio
import logging
import subprocess
import time
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)


def verify_minikube_docker_env() -> bool:
    """Verify we're using Minikube's Docker, not system Docker.
    
    Returns:
        True if using Minikube Docker, False otherwise
    """
    try:
        result = subprocess.run(
            ["docker", "info", "--format", "{{.Name}}"],
            capture_output=True,
            text=True,
            check=True,
            timeout=5
        )
        docker_host = result.stdout.strip()
        
        if "minikube" not in docker_host.lower():
            logger.warning(
                "⚠️  Not using Minikube Docker! Run: eval $(minikube docker-env)"
            )
            return False
        
        logger.info(f"✅ Using Minikube Docker: {docker_host}")
        return True
        
    except subprocess.TimeoutExpired:
        logger.error("Docker info command timed out")
        return False
    except subprocess.CalledProcessError as e:
        logger.error(f"Failed to verify Docker environment: {e}")
        return False
    except FileNotFoundError:
        logger.error("Docker command not found - is Docker installed?")
        return False


def verify_minikube_running() -> bool:
    """Verify Minikube cluster is running.
    
    Returns:
        True if Minikube is running, False otherwise
    """
    try:
        result = subprocess.run(
            ["minikube", "status", "--format", "{{.Host}}"],
            capture_output=True,
            text=True,
            check=True,
            timeout=5
        )
        status = result.stdout.strip()
        
        if status.lower() != "running":
            logger.error(f"Minikube is not running: {status}")
            return False
        
        logger.info("✅ Minikube is running")
        return True
        
    except subprocess.TimeoutExpired:
        logger.error("Minikube status command timed out")
        return False
    except subprocess.CalledProcessError:
        logger.error("Failed to get Minikube status - is Minikube installed?")
        return False
    except FileNotFoundError:
        logger.error("Minikube command not found - is Minikube installed?")
        return False


def verify_kubectl() -> bool:
    """Verify kubectl is installed and can connect to cluster.
    
    Returns:
        True if kubectl is functional, False otherwise
    """
    try:
        result = subprocess.run(
            ["kubectl", "cluster-info"],
            capture_output=True,
            text=True,
            check=True,
            timeout=10
        )
        
        if "Kubernetes" in result.stdout:
            logger.info("✅ kubectl is functional")
            return True
        
        logger.error("kubectl cluster-info did not return expected output")
        return False
        
    except subprocess.TimeoutExpired:
        logger.error("kubectl cluster-info timed out")
        return False
    except subprocess.CalledProcessError as e:
        logger.error(f"kubectl cluster-info failed: {e.stderr}")
        return False
    except FileNotFoundError:
        logger.error("kubectl command not found - is kubectl installed?")
        return False


def ensure_namespace(namespace: str = "adaptive-agents") -> bool:
    """Ensure Kubernetes namespace exists, create if missing.
    
    Args:
        namespace: Namespace name
        
    Returns:
        True if namespace exists or was created, False on error
    """
    try:
        # Check if namespace exists
        result = subprocess.run(
            ["kubectl", "get", "namespace", namespace],
            capture_output=True,
            text=True,
            timeout=5
        )
        
        if result.returncode == 0:
            logger.info(f"✅ Namespace '{namespace}' exists")
            return True
        
        # Create namespace
        result = subprocess.run(
            ["kubectl", "create", "namespace", namespace],
            capture_output=True,
            text=True,
            check=True,
            timeout=10
        )
        
        logger.info(f"✅ Created namespace '{namespace}'")
        return True
        
    except subprocess.TimeoutExpired:
        logger.error(f"Timeout creating namespace '{namespace}'")
        return False
    except subprocess.CalledProcessError as e:
        logger.error(f"Failed to create namespace '{namespace}': {e.stderr}")
        return False


async def wait_for_pod_ready(
    deployment_name: str,
    namespace: str = "adaptive-agents",
    timeout: int = 120
) -> bool:
    """Wait for a deployment's pod to be ready.
    
    Args:
        deployment_name: Name of the Deployment
        namespace: Kubernetes namespace
        timeout: Maximum time to wait in seconds
        
    Returns:
        True if pod is ready, False if timeout or error
    """
    start_time = time.time()
    
    while time.time() - start_time < timeout:
        try:
            result = subprocess.run(
                [
                    "kubectl", "wait",
                    f"--for=condition=ready",
                    f"pod",
                    f"--selector=app={deployment_name}",
                    f"--namespace={namespace}",
                    f"--timeout=10s"
                ],
                capture_output=True,
                text=True,
                timeout=15
            )
            
            if result.returncode == 0:
                logger.info(f"✅ Pod for deployment '{deployment_name}' is ready")
                return True
            
            # Wait before retry
            await asyncio.sleep(2)
            
        except subprocess.TimeoutExpired:
            logger.debug(f"kubectl wait timed out, retrying...")
            await asyncio.sleep(2)
        except Exception as e:
            logger.error(f"Error waiting for pod: {e}")
            return False
    
    logger.error(f"❌ Timeout waiting for pod '{deployment_name}' to be ready")
    return False


def start_port_forward(
    service_name: str,
    local_port: int,
    remote_port: int,
    namespace: str = "adaptive-agents"
) -> subprocess.Popen | None:
    """Start kubectl port-forward in background.
    
    Args:
        service_name: Kubernetes Service name
        local_port: Local port to bind
        remote_port: Remote port to forward to
        namespace: Kubernetes namespace
        
    Returns:
        Popen process object or None on error
    """
    try:
        proc = subprocess.Popen(
            [
                "kubectl", "port-forward",
                f"service/{service_name}",
                f"{local_port}:{remote_port}",
                f"--namespace={namespace}"
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True
        )
        
        # Give it a moment to start
        time.sleep(2)
        
        # Check if process is still running
        if proc.poll() is not None:
            stdout, stderr = proc.communicate()
            logger.error(f"Port-forward failed immediately: {stderr}")
            return None
        
        logger.info(f"✅ Port-forward started: {local_port} -> {service_name}:{remote_port}")
        return proc
        
    except Exception as e:
        logger.error(f"Failed to start port-forward: {e}")
        return None


def stop_port_forward(proc: subprocess.Popen) -> None:
    """Stop a kubectl port-forward process.
    
    Args:
        proc: Popen process from start_port_forward
    """
    if proc and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=5)
            logger.info("✅ Port-forward stopped")
        except subprocess.TimeoutExpired:
            proc.kill()
            logger.warning("⚠️  Port-forward killed (did not terminate gracefully)")
