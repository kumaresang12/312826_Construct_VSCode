"""
Jinja2-based manifest generation for the deploy service.

All resource sizing and the template directory are controlled via environment
variables so they can be overridden per deployment without code changes.
"""

import base64
import os
from pathlib import Path

from jinja2 import Environment, FileSystemLoader

# Override to point at custom templates (ECS task definitions, Nomad jobs, …).
DEPLOY_TEMPLATE_DIR = Path(
    os.environ.get(
        "DEPLOY_TEMPLATE_DIR",
        str(Path(__file__).resolve().parent / "k8s_templates"),
    )
)

# Workload resource sizing — env var names kept for backwards compatibility.
WORKLOAD_CPU_REQUEST = os.getenv("DEPLOY_CPU_REQUEST", "100m")
WORKLOAD_MEMORY_REQUEST = os.getenv("DEPLOY_MEMORY_REQUEST", "256Mi")
WORKLOAD_CPU_LIMIT = os.getenv("DEPLOY_CPU_LIMIT", "500m")
WORKLOAD_MEMORY_LIMIT = os.getenv("DEPLOY_MEMORY_LIMIT", "512Mi")

# Workload deployment behaviour.
DEPLOY_IMAGE_PULL_POLICY = os.getenv("DEPLOY_IMAGE_PULL_POLICY", "IfNotPresent")
DEPLOY_REPLICAS = int(os.getenv("DEPLOY_REPLICAS", "1"))
DEPLOY_INGRESS_CLASS = os.getenv("DEPLOY_INGRESS_CLASS", "alb")

_JINJA_ENV: Environment | None = None


def _get_jinja_env() -> Environment:
    global _JINJA_ENV
    if _JINJA_ENV is None:
        _JINJA_ENV = Environment(
            loader=FileSystemLoader(str(DEPLOY_TEMPLATE_DIR)),
            trim_blocks=True,
            lstrip_blocks=True,
            keep_trailing_newline=True,
        )
    return _JINJA_ENV


def generate_deployment_yaml(
    name: str,
    namespace: str,
    image: str,
    port: int,
    agent_id: str,
    configmap_name: str | None = None,
    secret_name: str | None = None,
    cpu_request: str = WORKLOAD_CPU_REQUEST,
    memory_request: str = WORKLOAD_MEMORY_REQUEST,
    cpu_limit: str = WORKLOAD_CPU_LIMIT,
    memory_limit: str = WORKLOAD_MEMORY_LIMIT,
    image_pull_policy: str = DEPLOY_IMAGE_PULL_POLICY,
    replicas: int = DEPLOY_REPLICAS,
    config_env_keys: list[str] | None = None,
    secret_env_keys: list[str] | None = None,
) -> str:
    return _get_jinja_env().get_template("deployment.yaml.j2").render(
        name=name,
        namespace=namespace,
        image=image,
        port=port,
        agent_id=agent_id,
        configmap_name=configmap_name,
        secret_name=secret_name,
        cpu_request=cpu_request,
        memory_request=memory_request,
        cpu_limit=cpu_limit,
        memory_limit=memory_limit,
        image_pull_policy=image_pull_policy,
        replicas=replicas,
        config_env_keys=config_env_keys or [],
        secret_env_keys=secret_env_keys or [],
    )


def generate_service_yaml(name: str, namespace: str, port: int, agent_id: str) -> str:
    return _get_jinja_env().get_template("service.yaml.j2").render(
        name=name,
        namespace=namespace,
        port=port,
        agent_id=agent_id,
        deployment_name=f"{agent_id}-deployment",
    )


def generate_ingress_yaml(
    name: str,
    namespace: str,
    service_name: str,
    agent_port: int,
    ingress_class: str = DEPLOY_INGRESS_CLASS,
) -> str:
    return _get_jinja_env().get_template("ingress.yaml.j2").render(
        name=name,
        namespace=namespace,
        service_name=service_name,
        agent_port=agent_port,
        ingress_class=ingress_class,
    )


def generate_namespace_yaml(namespace: str) -> str:
    return _get_jinja_env().get_template("namespace.yaml.j2").render(namespace=namespace)


def generate_configmap_yaml(name: str, namespace: str, data: dict[str, str]) -> str:
    return _get_jinja_env().get_template("configmap.yaml.j2").render(
        name=name,
        namespace=namespace,
        items=data,
    )


def generate_secret_yaml(name: str, namespace: str, data: dict[str, str]) -> str:
    encoded = {k: base64.b64encode(v.encode()).decode() for k, v in data.items()}
    return _get_jinja_env().get_template("secret.yaml.j2").render(
        name=name,
        namespace=namespace,
        items=encoded,
    )
