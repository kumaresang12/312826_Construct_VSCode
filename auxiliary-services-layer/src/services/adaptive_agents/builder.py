"""Core builder logic for adaptive agent generation.

Lifted from POC builder implementation and adapted for ASL integration.
"""

import asyncio
import atexit
import json
import logging
import os
import random
import re
import shutil
import socket
import subprocess
import time
from pathlib import Path
from string import Template
from typing import Any

import httpx
from jinja2 import Environment, FileSystemLoader

from app.core.config import settings

logger = logging.getLogger(__name__)

# Directory paths
BASE_DIR = Path(__file__).resolve().parent
TEMPLATE_DIR = BASE_DIR / "templates"  # services/adaptive_agents/templates
ROOT_DIR = BASE_DIR.parent.parent.parent  # auxiliary-services-layer root

# Fixed output directory for generated agents, relative to ROOT_DIR.
# Hardcoded (not configurable) — agents live under tmp/ so they are treated as
# disposable build artifacts.
BUILDER_OUTPUT_DIR = "tmp/agents"

# All generated agents listen on this port (hardcoded in the agent template).
AGENT_DEFAULT_PORT = 8000

# Jinja2 templates for Kubernetes manifests
K8S_TEMPLATE_DIR = BASE_DIR / "k8s_templates"
_K8S_JINJA_ENV: Environment | None = None


def _get_k8s_jinja_env() -> Environment:
    global _K8S_JINJA_ENV
    if _K8S_JINJA_ENV is None:
        _K8S_JINJA_ENV = Environment(
            loader=FileSystemLoader(str(K8S_TEMPLATE_DIR)),
            trim_blocks=True,
            lstrip_blocks=True,
            keep_trailing_newline=True,
        )
    return _K8S_JINJA_ENV


# Default resource requests/limits for deployed agent pods.
# Sized for a FastAPI + LangGraph agent; adjust per-agent in DeployAgentRequest if needed.
K8S_CPU_REQUEST = "100m"
K8S_MEMORY_REQUEST = "256Mi"
K8S_CPU_LIMIT = "500m"
K8S_MEMORY_LIMIT = "512Mi"

# Constants
DEFAULT_CONFIG_VERSION = "1.0"
DEFAULT_TEMPLATE_VERSION = "0.1.0"
DEFAULT_AGENT_VERSION = "1.0.0"
DEFAULT_MODEL_NAME = settings.builder_litellm_default_model
DEFAULT_MODEL_TEMPERATURE = 0
DEFAULT_ENV_VARS_REQUIRED = [
    "LLM_MODEL",
]
DEFAULT_A2A_INPUT_MODES = ["text", "text/plain"]
DEFAULT_A2A_OUTPUT_MODES = ["text", "text/plain"]
DEFAULT_A2A_STREAMING = True
DEFAULT_A2A_PUSH_NOTIFICATIONS = False
DEFAULT_AGENT_DEPENDENCIES = [
    "a2a-sdk==1.0.3",
    "fastapi",
    "uvicorn",
    "httpx",
    "python-dotenv",
    "sse-starlette",
    "langchain-litellm",
    "langgraph",
    "pydantic",
    "boto3",
]

PYTHON_TYPE_MAP = {
    "str": "str",
    "string": "str",
    "int": "int",
    "integer": "int",
    "float": "float",
    "number": "float",
    "bool": "bool",
    "boolean": "bool",
    "dict": "dict",
    "object": "dict",
    "list": "list",
    "array": "list",
}


# ── Validation ───────────────────────────────────────────────────────────────


def assert_identifier(value: str, label: str) -> None:
    """Validate that a value is a valid Python identifier.
    
    Args:
        value: The string to validate
        label: Human-readable label for error messages
        
    Raises:
        ValueError: If value is not a valid identifier (must start with letter or underscore,
                   then contain only letters, numbers, or underscores)
    """
    if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", value):
        raise ValueError(f"Invalid {label}: {value}")


def validate_config(config: dict[str, Any]) -> None:
    """Validate that the agent config has all required fields and valid identifiers."""
    required = [
        "agent",
        "server",
        "skills",
        "runtime",
    ]
    missing = [field for field in required if field not in config]
    if missing:
        raise ValueError(f"Missing required config fields: {missing}")

    required_sections = {
        "agent": ["id", "domain", "name", "description"],
        "server": ["bind_host", "public_host", "port"],
        "runtime": ["system_prompt"],
    }
    for section, fields in required_sections.items():
        missing_fields = [
            field for field in fields if field not in config[section]
        ]
        if missing_fields:
            raise ValueError(
                f"Missing required config fields in {section}: "
                f"{missing_fields}"
            )

    skills = config["skills"]
    if not isinstance(skills, list) or not skills:
        raise ValueError("Config field 'skills' must be a non-empty list")

    skill_fields = ["id", "name", "description", "tags", "examples"]
    for index, skill in enumerate(skills):
        missing_fields = [field for field in skill_fields if field not in skill]
        if missing_fields:
            raise ValueError(
                f"Missing required config fields in skills[{index}]: "
                f"{missing_fields}"
            )

    assert_identifier(config["agent"]["domain"], "agent domain")
    for index, skill in enumerate(skills):
        assert_identifier(skill["id"], f"skills[{index}] id")

    for tool in config.get("tools", []):
        assert_identifier(tool["name"], "tool name")
        for parameter in tool.get("parameters", []):
            assert_identifier(parameter["name"], "tool parameter name")


# ── Path Management ──────────────────────────────────────────────────────────


def output_folder_from_config(config: dict[str, Any]) -> str:
    """Compute the output folder path from config.
    
    Args:
        config: Agent configuration dictionary
        
    Returns:
        Relative path like "agents/my_agent_id"
    """
    return f"{BUILDER_OUTPUT_DIR}/{config['agent']['id']}"


def ensure_safe_output_dir(output_dir: Path) -> None:
    """Validate that output directory is within project root and not the root itself.
    
    Args:
        output_dir: Path to validate
        
    Raises:
        RuntimeError: If output_dir is outside project root or is the project root
    """
    root = ROOT_DIR.resolve()
    try:
        output_dir.relative_to(root)
    except ValueError as exc:
        raise RuntimeError("Output folder must be inside the project root.") from exc
    if output_dir == root:
        raise RuntimeError("Output folder cannot be the project root.")


# ── Agent Rendering ──────────────────────────────────────────────────────────


def render_agent(config: dict[str, Any], output_dir: Path) -> None:
    """Generate a complete agent from config by copying template and rendering placeholders.
    
    Args:
        config: Agent configuration dictionary
        output_dir: Destination folder for generated agent
        
    This function:
    1. Copies template directory to output_dir
    2. Renders all .tmpl files with config values
    3. Generates tools.py from tool definitions
    4. Writes .env and .env.example files
    5. Writes config.json for metadata
    """
    shutil.copytree(TEMPLATE_DIR, output_dir)

    replacements = build_replacements(config)
    render_templates(output_dir, replacements)
    write_tools_file(output_dir / "app" / "tools.py", config.get("tools", []))
    write_env_file(output_dir, config)
    write_env_example_file(output_dir)
    write_config_file(output_dir, config)


def render_agent_to_memory(config: dict[str, Any]) -> dict[str, str]:
    """Generate all agent files in memory without touching the filesystem.

    Walks the template directory, renders .tmpl files with config substitutions,
    then adds the dynamically generated files (tools.py, .env, .env.example,
    config.json) — mirroring exactly what render_agent() writes to disk.

    Returns:
        Mapping of relative path (POSIX string) → file content, ready for
        streaming to S3 via stream_agent_files().
    """
    files: dict[str, str] = {}
    replacements = build_replacements(config)

    for template_path in sorted(TEMPLATE_DIR.rglob("*")):
        if not template_path.is_file():
            continue
        relative = template_path.relative_to(TEMPLATE_DIR)
        try:
            content = template_path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            logger.warning("[BUILDER] Skipping binary template file: %s", relative)
            continue
        if template_path.suffix == ".tmpl":
            content = Template(content).safe_substitute(replacements)
            relative = relative.with_suffix("")
        files[relative.as_posix()] = content

    # Dynamic files override any template-generated versions
    files["app/tools.py"] = build_tools_content(config.get("tools", []))
    files[".env"] = build_env_content(config)
    files[".env.example"] = build_env_example_content()
    files["config.json"] = build_config_json_content(config)

    return files


def build_replacements(config: dict[str, Any]) -> dict[str, str]:
    """Build template variable replacements from config.
    
    Args:
        config: Agent configuration dictionary
        
    Returns:
        Dictionary mapping template variable names to string values
    """
    agent = config["agent"]
    server = config["server"]
    skills = config["skills"]
    runtime = config["runtime"]
    provider = agent.get("provider", {})

    # Serialize every skill into a single list literal the agent template can
    # iterate over when building its A2A AgentCard.
    skills_literal = [
        {
            "id": skill["id"],
            "name": skill["name"],
            "description": skill["description"],
            "tags": skill.get("tags", []),
            "examples": skill.get("examples", []),
        }
        for skill in skills
    ]

    return {
        "CONFIG_VERSION": repr(DEFAULT_CONFIG_VERSION),
        "TEMPLATE_VERSION": repr(DEFAULT_TEMPLATE_VERSION),
        "PROJECT_NAME": project_name_from_config(config),
        "AGENT_ID": repr(agent["id"]),
        "AGENT_DOMAIN": repr(agent["domain"]),
        "AGENT_CARD_NAME": agent["name"],
        "AGENT_CARD_DESCRIPTION": agent["description"],
        "AGENT_VERSION": DEFAULT_AGENT_VERSION,
        "PROVIDER_ORGANIZATION": provider.get("organization", ""),
        "PROVIDER_URL": provider.get("url", ""),
        "BIND_HOST": repr(server.get("bind_host", "0.0.0.0")),
        "PUBLIC_HOST": repr(server.get("public_host", "localhost")),
        "PORT": str(server["port"]),
        "MODEL_NAME": DEFAULT_MODEL_NAME,
        "MODEL_TEMPERATURE": str(DEFAULT_MODEL_TEMPERATURE),
        "SYSTEM_PROMPT": repr(runtime["system_prompt"]),
        "SKILLS": repr(skills_literal),
        "A2A_INPUT_MODES": repr(DEFAULT_A2A_INPUT_MODES),
        "A2A_OUTPUT_MODES": repr(DEFAULT_A2A_OUTPUT_MODES),
        "A2A_STREAMING": repr(DEFAULT_A2A_STREAMING),
        "A2A_PUSH_NOTIFICATIONS": repr(DEFAULT_A2A_PUSH_NOTIFICATIONS),
        "DEPENDENCIES": format_dependencies(DEFAULT_AGENT_DEPENDENCIES),
        "ENV_VARS_REQUIRED": repr(DEFAULT_ENV_VARS_REQUIRED),
    }


def render_templates(folder: Path, replacements: dict[str, str]) -> None:
    """Find and render all .tmpl files in a folder tree using string substitution.
    
    Args:
        folder: Root folder to search recursively
        replacements: Dict mapping template variables to replacement strings
        
    Template files are rendered using Python's Template.safe_substitute() and
    renamed to remove the .tmpl extension.
    """
    for path in folder.rglob("*.tmpl"):
        rendered = Template(path.read_text(encoding="utf-8")).safe_substitute(
            replacements
        )
        target = path.with_suffix("")
        target.write_text(rendered, encoding="utf-8")
        path.unlink()


# ── Tool Generation ──────────────────────────────────────────────────────────


def build_tools_content(tools: list[dict[str, Any]]) -> str:
    """Return tools.py file content as a string."""
    imports = [
        "from typing import Any",
        "",
        "import httpx",
        "from langchain_core.tools import tool",
        "",
        "",
    ]
    functions = [render_tool(tool_config) for tool_config in tools]
    tool_names = ", ".join(tool["name"] for tool in tools)
    return "\n".join(imports + functions + [f"TOOLS = [{tool_names}]\n"])


def write_tools_file(path: Path, tools: list[dict[str, Any]]) -> None:
    """Generate tools.py file with LangChain tool definitions.

    Args:
        path: Output path for tools.py
        tools: List of tool configuration dictionaries

    Each tool config should have:
        - name: Tool function name
        - description: Tool docstring
        - parameters: List of {name, type} parameter definitions
    """
    path.write_text(build_tools_content(tools), encoding="utf-8")


def render_tool(tool_config: dict[str, Any]) -> str:
    """Generate Python function code for a single tool definition.
    
    Args:
        tool_config: Tool configuration with name, description, parameters
        
    Returns:
        Python function source code with @tool decorator
    """
    name = tool_config["name"]
    description = tool_config["description"]
    parameters = tool_config.get("parameters", [])

    signature = ", ".join(
        f"{parameter['name']}: {python_type(parameter.get('type', 'str'))}"
        for parameter in parameters
    )

    return "\n".join(
        [
            "@tool",
            f"def {name}({signature}) -> Any:",
            f"    {description!r}",
            '    raise NotImplementedError("Tool implementation required.")',
            "",
            "",
        ]
    )


def python_type(config_type: str) -> str:
    """Map config type strings to Python type annotations.
    
    Args:
        config_type: Type name from config (str, string, int, integer, etc.)
        
    Returns:
        Python type annotation string (defaults to Any if not found)
    """
    return PYTHON_TYPE_MAP.get(config_type.lower(), "Any")


# ── Environment Files ────────────────────────────────────────────────────────


def build_env_content(config: dict[str, Any]) -> str:
    """Return .env file content as a string."""
    runtime_secrets = config.get("runtime_secrets", {})

    llm_model = (
        runtime_secrets.get("LLM_MODEL")
        or os.getenv("BUILDER_LLM_MODEL")
        or os.getenv("BUILDER_LITELLM_DEFAULT_MODEL")
        or DEFAULT_MODEL_NAME
    )
    llm_api_base = runtime_secrets.get("LLM_API_BASE", "") or os.getenv("BUILDER_LLM_API_BASE", "")
    llm_api_key = runtime_secrets.get("LLM_API_KEY", "")
    aws_region = runtime_secrets.get("AWS_REGION") or runtime_secrets.get("AWS_REGION_NAME") or "us-east-1"

    aws_access_key_id = runtime_secrets.get("AWS_ACCESS_KEY_ID", "")
    aws_secret_access_key = runtime_secrets.get("AWS_SECRET_ACCESS_KEY", "")
    aws_region_name = runtime_secrets.get("AWS_REGION_NAME", "")
    azure_api_key = runtime_secrets.get("AZURE_API_KEY", "")
    azure_api_base = runtime_secrets.get("AZURE_API_BASE", "")
    azure_api_version = runtime_secrets.get("AZURE_API_VERSION", "")
    openai_api_key = runtime_secrets.get("OPENAI_API_KEY", "")
    anthropic_api_key = runtime_secrets.get("ANTHROPIC_API_KEY", "")

    return (
        "# Runtime settings for this generated agent\n"
        "# This agent is fully independent - all values configured at creation time.\n"
        "# WARNING: This file contains credentials - do not commit to version control!\n"
        "\n"
        "# LLM Configuration\n"
        f"LLM_MODEL={llm_model}\n"
        f"LLM_API_KEY={llm_api_key}\n"
        f"LLM_API_BASE={llm_api_base}\n"
        "\n"
        "# AWS Bedrock credentials\n"
        f"AWS_ACCESS_KEY_ID={aws_access_key_id}\n"
        f"AWS_SECRET_ACCESS_KEY={aws_secret_access_key}\n"
        f"AWS_REGION={aws_region}\n"
        f"AWS_REGION_NAME={aws_region_name}\n"
        "\n"
        "# Azure OpenAI credentials\n"
        f"AZURE_API_KEY={azure_api_key}\n"
        f"AZURE_API_BASE={azure_api_base}\n"
        f"AZURE_API_VERSION={azure_api_version}\n"
        "\n"
        "# Other provider credentials\n"
        f"OPENAI_API_KEY={openai_api_key}\n"
        f"ANTHROPIC_API_KEY={anthropic_api_key}\n"
    )


def write_env_file(output_dir: Path, config: dict[str, Any]) -> None:
    """Write .env file with all configuration including credentials."""
    content = build_env_content(config)
    (output_dir / ".env").write_text(content, encoding="utf-8")

    runtime_secrets = config.get("runtime_secrets", {})
    llm_model = runtime_secrets.get("LLM_MODEL") or DEFAULT_MODEL_NAME
    logger.info(f"✅ Wrote .env with LLM_MODEL={llm_model}")

    provided = [k for k in ("LLM_API_KEY", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY",
                             "AZURE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY")
                if runtime_secrets.get(k)]
    if provided:
        logger.info(f"✅ Credentials stored in .env: {', '.join(provided)}")
    else:
        logger.warning("⚠️  No credentials provided in runtime_secrets - agent may not be runnable")


def build_env_example_content() -> str:
    """Return .env.example file content as a string."""
    return (
        "# Copy this file to .env and fill in your values before running the agent.\n"
        "\n"
        "# LLM Configuration (Direct Provider Access)\n"
        f"LLM_MODEL={DEFAULT_MODEL_NAME}\n"
        "LLM_API_KEY=your-api-key-here\n"
        "# Optional for custom OpenAI-compatible endpoints\n"
        "LLM_API_BASE=\n"
        "\n"
        "# AWS Bedrock credentials\n"
        "AWS_ACCESS_KEY_ID=your-aws-access-key\n"
        "AWS_SECRET_ACCESS_KEY=your-aws-secret-key\n"
        "AWS_REGION=us-east-1\n"
        "AWS_REGION_NAME=us-east-1\n"
        "\n"
        "# Azure OpenAI credentials\n"
        "AZURE_API_KEY=your-azure-key\n"
        "AZURE_API_BASE=https://your-resource.openai.azure.com\n"
        "AZURE_API_VERSION=2024-02-15-preview\n"
        "\n"
        "# Other provider credentials\n"
        "OPENAI_API_KEY=your-openai-key\n"
        "ANTHROPIC_API_KEY=your-anthropic-key\n"
    )


def write_env_example_file(output_dir: Path) -> None:
    """Write a .env.example with placeholder comments for operators."""
    (output_dir / ".env.example").write_text(build_env_example_content(), encoding="utf-8")


def build_config_json_content(config: dict[str, Any]) -> str:
    """Return config.json file content as a string."""
    config_data = {
        "agent": {
            "id": config["agent"]["id"],
            "name": config["agent"]["name"],
            "description": config["agent"]["description"],
            "version": config["agent"].get("version", DEFAULT_AGENT_VERSION),
        },
        "server": {
            "port": config["server"]["port"],
            "public_host": config["server"]["public_host"],
        },
        "config_version": config.get("config_version", DEFAULT_CONFIG_VERSION),
    }
    return json.dumps(config_data, indent=2)


def write_config_file(output_dir: Path, config: dict[str, Any]) -> None:
    """Write config.json file with agent metadata."""
    (output_dir / "config.json").write_text(build_config_json_content(config), encoding="utf-8")
    logger.info("✅ Created config.json with agent metadata")


# ── Utilities ────────────────────────────────────────────────────────────────


def project_name_from_config(config: dict[str, Any]) -> str:
    """Convert agent name to a valid kebab-case project name.
    
    Args:
        config: Agent configuration dictionary
        
    Returns:
        Kebab-case project name
    """
    return slugify_kebab(config["agent"]["name"])


def slugify_kebab(value: str) -> str:
    """Convert any string to lowercase kebab-case.
    
    Args:
        value: Input string
        
    Returns:
        Kebab-case version (lowercase, hyphens, no special chars)
        
    Raises:
        ValueError: If no letters or numbers in the input
    """
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", value.strip()).strip("-").lower()
    if not slug:
        raise ValueError("Agent name must contain at least one letter or number.")
    return slug


def format_dependencies(dependencies: list[str]) -> str:
    """Format dependency list for Python code (requirements in setup.py format).
    
    Args:
        dependencies: List of package names
        
    Returns:
        Formatted multi-line string with trailing commas
    """
    lines = [f'    "{dependency}",' for dependency in dependencies]
    return "\n".join(lines)


# ── High-level Create Function ───────────────────────────────────────────────


def create_agent(
    config: dict[str, Any],
    overwrite: bool = False,
    store_s3: bool = True,
    user_id: str = "",
    in_memory_rendering: bool = True,
) -> dict[str, Any]:
    """Create a new agent from configuration.

    Args:
        config:              Agent configuration dictionary
        overwrite:           If True, overwrite existing tmp folder (only relevant when in_memory_rendering=False)
        store_s3:            If True, upload generated files to S3 under S3_AGENT_PREFIX
        user_id:             Authenticated user ID — used to scope the S3 key
        in_memory_rendering: If True, generate files in memory and stream directly to S3
                             (no tmp folder written). If False, write to tmp first then
                             upload (backward-compatible path).

    Returns:
        Dictionary with output_folder, output_path, agent_url, docker_image, s3_prefix

    Raises:
        ValueError: If config validation fails
        RuntimeError: If output directory issues arise or S3 upload fails
    """
    validate_config(config)

    output_folder = output_folder_from_config(config)
    agent_id = config["agent"]["id"]
    agent_url = f"http://{config['server']['public_host']}:{config['server']['port']}"
    docker_image = project_name_from_config(config)

    s3_prefix = None

    if store_s3 and in_memory_rendering:
        # Generate entirely in memory — no tmp folder created
        from services.file_uploads.s3_service import stream_agent_tarball
        files = render_agent_to_memory(config)
        s3_prefix = stream_agent_tarball(files, agent_id, user_id)
        logger.info(f"✅ Agent streamed to S3: {s3_prefix}")
        return {
            "agent_id": agent_id,
            "output_folder": output_folder,
            "output_path": None,
            "agent_url": agent_url,
            "docker_image": docker_image,
            "s3_prefix": s3_prefix,
        }

    # Disk path — write to tmp (backward compatible)
    output_dir = (ROOT_DIR / output_folder).resolve()
    ensure_safe_output_dir(output_dir)

    if output_dir.exists():
        if not overwrite:
            raise RuntimeError(
                f"Agent folder already exists: {output_folder}. "
                "Set overwrite=true to replace it."
            )
        logger.info(f"Overwriting existing agent folder: {output_folder}")
        shutil.rmtree(output_dir)

    render_agent(config, output_dir)

    if store_s3:
        from services.file_uploads.s3_service import upload_agent_tarball
        s3_prefix = upload_agent_tarball(output_dir, agent_id, user_id)
        shutil.rmtree(output_dir)
        logger.info(f"🗑️  Removed tmp folder after S3 upload: {output_folder}")

    logger.info(f"✅ Agent created: {output_folder}")

    return {
        "agent_id": agent_id,
        "output_folder": output_folder,
        "output_path": str(output_dir),
        "agent_url": agent_url,
        "docker_image": docker_image,
        "s3_prefix": s3_prefix,
    }


# ── Build/Deploy/Test Functions ──────────────────────────────────────────────


def load_agent_config_json(agent_folder: str) -> dict[str, Any]:
    """Load the generated agent's config.json metadata.

    Written by write_config_file() at create time, this holds agent/server
    metadata (including server.port) used by deploy/test.

    Args:
        agent_folder: Generated agent folder, relative to ROOT_DIR

    Returns:
        Parsed config.json contents

    Raises:
        ValueError: If the agent folder or config.json does not exist
    """
    agent_path = (ROOT_DIR / agent_folder).resolve()
    config_path = agent_path / "config.json"
    if not config_path.exists():
        raise ValueError(f"config.json not found for agent folder: {agent_folder}")
    with open(config_path, "r", encoding="utf-8") as f:
        return json.load(f)


async def build_agent_via_service(agent_id: str, user_id: str) -> dict[str, Any]:
    """Build agent Docker image via Build Service.
    
    CRITICAL ISOLATION: ASL never downloads code or runs docker commands.
    All build work happens in a separate Build Service process/container.
    
    Args:
        agent_id: Agent ID (code must already exist in S3)
        user_id: User ID for S3 path scoping (from Keycloak token)
        
    Returns:
        Dictionary with image_name (full ref), build_id, build_output
        
    Raises:
        ValueError: If agent_id or user_id is invalid
        RuntimeError: If Build Service call fails
    """
    from uuid import uuid4
    
    # Validate inputs
    if not agent_id:
        raise ValueError("agent_id is required")
    if not user_id:
        raise ValueError("user_id is required")
    
    # Generate unique build_id
    build_id = uuid4().hex[:8]
    
    # Construct image reference
    image_ref = f"{settings.agent_registry}/{agent_id}:{build_id}"
    
    # Construct S3 key (matches CREATE's upload path)
    # Path: {s3_agent_prefix}/{user_id}/{agent_id}.tar.gz
    s3_key = f"{settings.s3_agent_prefix}/{user_id}/{agent_id}.tar.gz"
    
    logger.info(f"[BUILD] Calling Build Service for agent '{agent_id}', build_id '{build_id}'")
    logger.info(f"[BUILD] Image ref: {image_ref}")
    logger.info(f"[BUILD] S3 key: s3://{settings.s3_bucket_name}/{s3_key}")
    
    # Call Build Service - ASL never touches code
    try:
        async with httpx.AsyncClient(timeout=600.0) as client:
            response = await client.post(
                f"{settings.build_service_url}/build",
                json={
                    "agent_id": agent_id,
                    "image_ref": image_ref,
                    "s3_bucket": settings.s3_bucket_name,
                    "s3_key": s3_key,
                }
            )
            response.raise_for_status()
            result = response.json()
            
            logger.info(f"[BUILD] ✅ Build successful: {result['image_ref']}")
            
            return {
                "image_name": result["image_ref"],
                "build_id": result["build_id"],
                "build_output": result.get("build_output", "")
            }
    except httpx.HTTPStatusError as e:
        error_detail = e.response.text
        logger.error(f"[BUILD] ❌ Build Service returned error: {error_detail}")
        raise RuntimeError(f"Build Service failed: {error_detail}") from e
    except httpx.RequestError as e:
        logger.error(f"[BUILD] ❌ Failed to connect to Build Service: {e}")
        raise RuntimeError(f"Build Service unreachable at {settings.build_service_url}: {e}") from e
    except Exception as e:
        logger.error(f"[BUILD] ❌ Unexpected error calling Build Service: {e}")
        raise RuntimeError(f"Build failed: {e}") from e


# Persistent kubectl port-forwards that expose deployed agents to a host-side
# LiteLLM proxy at http://localhost:<local_port>. Keyed by agent_id and kept
# alive past the deploy request so LiteLLM can keep reaching the agent.
_AGENT_PORT_FORWARDS: dict[str, tuple[int, subprocess.Popen]] = {}


def _find_free_local_port() -> int:
    """Pick a currently-free localhost TCP port."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def stop_agent_port_forward(agent_id: str) -> None:
    """Terminate and forget any persistent port-forward for an agent."""
    from services.kubernetes.k8s_client import stop_port_forward

    entry = _AGENT_PORT_FORWARDS.pop(agent_id, None)
    if entry is not None:
        _, proc = entry
        stop_port_forward(proc)
        logger.info(f"Stopped persistent port-forward for agent '{agent_id}'")


def ensure_agent_port_forward(
    agent_id: str, service_name: str, namespace: str, agent_port: int
) -> int:
    """Establish (or refresh) a persistent kubectl port-forward to an agent's Service.

    The forward is kept alive past the deploy request so a host-side LiteLLM proxy
    can reach the agent at ``http://localhost:<local_port>``. Re-deploying the same
    agent tears down the old forward and starts a fresh one.

    Args:
        agent_id: Agent ID (registry key).
        service_name: K8s Service name fronting the agent.
        namespace: K8s namespace.
        agent_port: Port the agent's Service exposes.

    Returns:
        The local port bound on the ASL host.

    Raises:
        RuntimeError: If the port-forward could not be started.
    """
    from services.kubernetes.k8s_client import start_port_forward

    # Drop any existing forward for this agent (stale or being redeployed).
    stop_agent_port_forward(agent_id)

    local_port = _find_free_local_port()
    proc = start_port_forward(
        service_name=service_name,
        local_port=local_port,
        remote_port=agent_port,
        namespace=namespace,
    )
    if not proc:
        raise RuntimeError(
            f"Failed to start persistent port-forward to service '{service_name}'"
        )
    _AGENT_PORT_FORWARDS[agent_id] = (local_port, proc)
    logger.info(
        f"Persistent port-forward for agent '{agent_id}': "
        f"localhost:{local_port} -> {service_name}:{agent_port} (ns={namespace})"
    )
    return local_port


@atexit.register
def _cleanup_agent_port_forwards() -> None:
    """Terminate all persistent agent port-forwards on ASL shutdown."""
    for agent_id in list(_AGENT_PORT_FORWARDS.keys()):
        stop_agent_port_forward(agent_id)


async def _poll_litellm_agent_url(
    client: httpx.AsyncClient,
    litellm_url: str,
    agent_name: str,
    headers: dict[str, str],
    timeout: int = 30,
    interval: float = 2.0,
) -> str:
    """Poll GET /v1/agents until the named agent appears with a non-empty url.

    Args:
        client: Shared httpx async client.
        litellm_url: LiteLLM proxy base URL (trailing slash already stripped).
        agent_name: Agent name to locate in the listing.
        headers: Auth headers for the LiteLLM API.
        timeout: Max seconds to wait.
        interval: Seconds between polls.

    Returns:
        The url stored by LiteLLM for the agent (from agent_card_params.url).

    Raises:
        RuntimeError: If the agent does not appear with a non-empty url within timeout.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        resp = await client.get(f"{litellm_url}/v1/agents", headers=headers)
        resp.raise_for_status()
        for agent in resp.json():
            if agent.get("agent_name") == agent_name:
                url = (agent.get("agent_card_params") or {}).get("url", "")
                if url:
                    return url
        await asyncio.sleep(interval)
    raise RuntimeError(
        f"Agent '{agent_name}' did not appear in LiteLLM /v1/agents with a "
        f"non-empty url within {timeout}s"
    )


async def register_deployed_agent_litellm(
    *,
    probe_url: str,
    registered_agent_url: str,
    litellm_url: str,
    litellm_api_key: str = "",
    litellm_model_name: str | None = None,
    health_timeout: int = 120,
    health_interval: float = 2.0,
) -> dict[str, Any]:
    """Register a deployed agent with a LiteLLM proxy server.

    Waits for the agent to become healthy (probed at ``probe_url``), fetches its
    A2A AgentCard, and registers it with LiteLLM's agent management API
    (``POST {litellm_url}/v1/agents``). The registration is an upsert: on a
    uniqueness conflict the existing agent is deleted and re-created.

    Args:
        probe_url: URL the ASL uses to reach the agent for the health check and
            AgentCard fetch (typically the persistent port-forward,
            ``http://localhost:<port>``).
        registered_agent_url: URL LiteLLM should use to reach the agent (written
            into the registered AgentCard).
        litellm_url: Base URL of the LiteLLM proxy.
        litellm_api_key: Optional Bearer token for the LiteLLM admin API.
        litellm_model_name: Optional model alias to register; defaults to
            ``a2a/<agent_name>``.
        health_timeout: Seconds to wait for the agent to report healthy.
        health_interval: Seconds between health probes.

    Returns:
        The LiteLLM registration response JSON.

    Raises:
        RuntimeError: If the agent never becomes healthy.
        httpx.HTTPStatusError: If registration ultimately fails.
    """
    litellm_url = litellm_url.rstrip("/")
    probe_url = probe_url.rstrip("/")

    async with httpx.AsyncClient(timeout=15) as client:
        # Wait for the agent to become healthy.
        deadline = time.monotonic() + health_timeout
        while time.monotonic() < deadline:
            try:
                health = await client.get(f"{probe_url}/health")
                if health.status_code == 200 and health.json().get("status") == "ok":
                    break
            except Exception:
                pass
            await asyncio.sleep(health_interval)
        else:
            raise RuntimeError(
                f"Agent at {probe_url} did not become healthy within {health_timeout}s"
            )

        # Fetch the A2A AgentCard from the deployed agent.
        card_resp = await client.get(f"{probe_url}/.well-known/agent-card.json")
        card_resp.raise_for_status()
        card = card_resp.json()
        agent_name = card.get("name", "")

        model_name = litellm_model_name or f"a2a/{agent_name}"
        headers = {"Authorization": f"Bearer {litellm_api_key}"} if litellm_api_key else {}

        def _payload() -> dict[str, Any]:
            return {
                "agent_name": agent_name,
                "agent_description": card.get("description", ""),
                "litellm_params": {"model": model_name},
                "agent_card_params": {
                    **card,
                    "url": registered_agent_url.rstrip("/") + "/",
                },
            }

        reg = await client.post(
            f"{litellm_url}/v1/agents", json=_payload(), headers=headers
        )

        # Upsert: if the agent already exists, delete it and re-create.
        if reg.status_code not in (200, 201):
            if (
                "unique" in reg.text.lower()
                or "already exists" in reg.text.lower()
                or reg.status_code == 422
            ):
                existing = await client.get(f"{litellm_url}/v1/agents", headers=headers)
                existing.raise_for_status()
                existing_id = next(
                    (
                        a["agent_id"]
                        for a in existing.json()
                        if a.get("agent_name") == agent_name
                    ),
                    None,
                )
                if existing_id:
                    await client.delete(
                        f"{litellm_url}/v1/agents/{existing_id}", headers=headers
                    )
                reg = await client.post(
                    f"{litellm_url}/v1/agents", json=_payload(), headers=headers
                )
            reg.raise_for_status()

        # Poll until LiteLLM confirms the agent is visible with a populated url.
        confirmed_url = await _poll_litellm_agent_url(
            client=client,
            litellm_url=litellm_url,
            agent_name=agent_name,
            headers=headers,
        )
        logger.info(
            f"✅ Registered agent '{agent_name}' with LiteLLM at {litellm_url} "
            f"(model={model_name}, url={confirmed_url})"
        )
        return {**reg.json(), "registered_agent_url": confirmed_url}


def _log_kubectl_context() -> None:
    """Log the active kubectl context so operators can verify the target cluster."""
    try:
        result = subprocess.run(
            ["kubectl", "config", "current-context"],
            capture_output=True, text=True, timeout=5,
        )
        if result.returncode == 0:
            logger.info(f"   kubectl context: {result.stdout.strip()}")
        else:
            logger.warning("Could not determine kubectl context (is KUBECONFIG set?)")
    except (subprocess.TimeoutExpired, FileNotFoundError):
        pass  # verify_kubectl() will surface the real error


async def _verify_local_registry_image(image_name: str) -> None:
    """Verify an image exists in a local Docker registry via the v2 manifest API.

    Uses localhost on the host side even if the image_name contains
    host.minikube.internal (the K8s-side rewrite).
    """
    # Always probe from the host — normalise host.minikube.internal → localhost
    check_name = image_name.replace("host.minikube.internal", "localhost")

    slash_idx = check_name.find("/")
    if slash_idx == -1:
        logger.warning(f"Cannot verify image '{image_name}': no registry host found")
        return

    registry = check_name[:slash_idx]   # e.g. "localhost:5000"
    rest = check_name[slash_idx + 1:]   # e.g. "adaptive-agents/my-agent:abc12345"

    if ":" in rest.split("/")[-1]:
        repo, tag = rest.rsplit(":", 1)
    else:
        repo, tag = rest, "latest"

    url = f"http://{registry}/v2/{repo}/manifests/{tag}"
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.head(
                url,
                headers={"Accept": "application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json"},
                timeout=10.0,
            )
        if resp.status_code == 200:
            logger.info(f"✅ Image verified in local registry: {image_name}")
        elif resp.status_code == 404:
            raise RuntimeError(
                f"Image not found in local registry: {image_name}\n"
                f"  Checked: HEAD {url} → 404\n"
                "  Ensure the /build step completed successfully."
            )
        else:
            logger.warning(f"Registry returned HTTP {resp.status_code} for {url} — proceeding anyway")
    except httpx.RequestError as exc:
        logger.warning(f"Could not reach registry to verify '{image_name}': {exc} — proceeding")


async def _verify_ecr_image(image_name: str) -> None:
    """Verify an image exists in ECR via aws ecr describe-images."""
    slash_idx = image_name.find("/")
    if slash_idx == -1:
        logger.warning(f"Cannot verify ECR image '{image_name}': unexpected format")
        return

    rest = image_name[slash_idx + 1:]
    repo, tag = rest.rsplit(":", 1) if ":" in rest else (rest, "latest")

    try:
        result = subprocess.run(
            [
                "aws", "ecr", "describe-images",
                "--repository-name", repo,
                "--image-ids", f"imageTag={tag}",
                "--query", "imageDetails[0].imageTags",
                "--output", "json",
            ],
            capture_output=True, text=True, timeout=30,
        )
        if result.returncode == 0:
            logger.info(f"✅ Image verified in ECR: {image_name}")
        elif "ImageNotFoundException" in result.stderr or "does not exist" in result.stderr:
            raise RuntimeError(
                f"Image not found in ECR: {image_name}\n"
                f"  {result.stderr.strip()}\n"
                "  Ensure the /build step completed successfully."
            )
        else:
            logger.warning(f"ECR check returned {result.returncode}: {result.stderr.strip()} — proceeding")
    except FileNotFoundError:
        logger.warning("aws CLI not found — skipping ECR image verification")
    except subprocess.TimeoutExpired:
        logger.warning("ECR image verification timed out — proceeding")


async def _verify_image_in_registry(image_name: str) -> None:
    """Verify the image exists in its registry before applying the K8s Deployment.

    Raises RuntimeError if the image is confirmed absent.
    Logs a warning (does not raise) if the registry is temporarily unreachable.
    """
    logger.info(f"Verifying image exists in registry: {image_name}")
    if "amazonaws.com" in image_name:
        await _verify_ecr_image(image_name)
    else:
        await _verify_local_registry_image(image_name)


async def deploy_agent_k8s(
    agent_id: str,
    image_name: str,
    namespace: str = "adaptive-agents",
    deploy_mode: str = "local",
    runtime_secrets: dict[str, str] | None = None,
    env_config: dict[str, str] | None = None,
    register_to_litellm: bool = True,
    litellm_url: str | None = None,
    litellm_api_key: str | None = None,
    litellm_model_name: str | None = None,
    agent_public_url: str | None = None,
    health_timeout: int = 120,
) -> dict[str, Any]:
    """Deploy agent to a Kubernetes cluster.

    Starting point: image_name is a fully-qualified image reference already
    pushed to the registry (local or ECR) by the /build endpoint.  No agent
    code is read from disk — all configuration arrives via env_config and
    runtime_secrets.

    Creates:
    - ConfigMap from env_config (non-secret config)
    - Secret from runtime_secrets (credentials)
    - Deployment using the supplied image reference
    - Service (ClusterIP) for in-cluster access
    - Ingress (ALB) when DEPLOY_MODE=eks

    Args:
        agent_id: Agent ID (used for K8s resource naming)
        image_name: Full Docker image reference with tag (from /build)
        namespace: Kubernetes namespace (default: adaptive-agents)
        deploy_mode: "local" (default) uses port-forward for LiteLLM probe;
            "eks" creates an ALB Ingress and uses the public hostname.
        runtime_secrets: Optional runtime secrets (AWS creds, API keys, etc.)
        env_config: Optional environment config for ConfigMap (non-secret)
        register_to_litellm: Whether to register the agent with a LiteLLM proxy after deploy
        litellm_url: LiteLLM proxy base URL (defaults to settings.builder_litellm_base_url)
        litellm_api_key: Bearer token for the LiteLLM admin API (defaults to settings.builder_litellm_api_key)
        litellm_model_name: Model alias to register (defaults to 'a2a/<agent_name>')
        agent_public_url: Optional override for the URL registered with LiteLLM.
            When omitted the ASL auto-detects the right probe/registration URL
            based on DEPLOY_MODE.
        health_timeout: Seconds to wait for the agent to become healthy before registering

    Returns:
        Dictionary with deployment_name, service_name, agent_url, registration

    Raises:
        RuntimeError: If kubectl cannot reach the cluster or K8s deployment fails
    """
    from services.kubernetes.k8s_client import (
        verify_kubectl,
        ensure_namespace,
        wait_for_pod_ready,
    )

    # Verify kubectl can reach any cluster (Minikube or EKS)
    if not verify_kubectl():
        raise RuntimeError("kubectl cannot connect to Kubernetes cluster")
    _log_kubectl_context()

    # Verify image exists before creating any K8s resources
    await _verify_image_in_registry(image_name)

    # Ensure namespace exists
    if not ensure_namespace(namespace):
        raise RuntimeError(f"Failed to create/verify namespace: {namespace}")

    # Sanitize agent_id for Kubernetes (no underscores allowed in names)
    # DNS-1035 labels must start with a letter, so prefix with "agent-" if it starts with a digit
    k8s_name = agent_id.replace("_", "-")
    if k8s_name[0].isdigit():
        k8s_name = f"agent-{k8s_name}"

    deployment_name = f"{k8s_name}-deployment"
    service_name = f"{k8s_name}-service"
    configmap_name = f"{k8s_name}-config"
    secret_name = f"{k8s_name}-secret"

    # For Minikube local deploys, pods cannot reach "localhost" on the host machine.
    # Rewrite the registry hostname to the special Minikube DNS alias so the kubelet
    # can pull the image from the host-side local registry.
    # The original image_name is preserved in the response for the caller.
    k8s_image_name = image_name
    if deploy_mode == "local" and image_name.startswith("localhost:"):
        k8s_image_name = image_name.replace("localhost:", "host.minikube.internal:", 1)
        logger.info(f"   Rewriting image ref for Minikube: {image_name} → {k8s_image_name}")

    logger.info(f"Deploying agent '{agent_id}' to namespace '{namespace}'")

    # Step 1: ConfigMap — non-secret env vars supplied by caller
    env_data = env_config or {}
    if env_data:
        _create_configmap_kubectl(configmap_name, namespace, env_data)

    # Step 2: Secret — credentials supplied by caller
    secret_data = runtime_secrets or {}
    if secret_data:
        _create_secret_kubectl(secret_name, namespace, secret_data)

    # Step 3: Deployment
    deployment_yaml = _generate_deployment_yaml(
        name=deployment_name,
        namespace=namespace,
        image=k8s_image_name,
        port=AGENT_DEFAULT_PORT,
        agent_id=k8s_name,
        configmap_name=configmap_name if env_data else None,
        secret_name=secret_name if secret_data else None,
    )
    _apply_yaml_kubectl(deployment_yaml)

    # Step 4: Service (ClusterIP)
    service_yaml = _generate_service_yaml(
        name=service_name,
        namespace=namespace,
        port=AGENT_DEFAULT_PORT,
        agent_id=k8s_name,
    )
    _apply_yaml_kubectl(service_yaml)

    # Step 5: Wait for pod to be ready
    logger.info("Waiting for pod to be ready...")
    pod_ready = await wait_for_pod_ready(deployment_name, namespace, timeout=120)
    if not pod_ready:
        raise RuntimeError(f"Pod for deployment '{deployment_name}' did not become ready")

    # Step 6: Construct in-cluster agent URL (Service DNS)
    agent_url = f"http://{service_name}.{namespace}.svc.cluster.local:{AGENT_DEFAULT_PORT}"
    logger.info(f"✅ Deployed agent '{agent_id}' to Kubernetes")
    logger.info(f"   Service: {service_name}.{namespace}")
    logger.info(f"   URL: {agent_url}")

    # Step 7: Register the deployed agent with LiteLLM. Failure is a hard error —
    # the caller receives a 500 so IH knows the agent is not yet reachable via
    # the proxy. The K8s resources remain running so a retry is safe.
    registration: dict[str, Any] = {
        "status": "skipped",
        "message": "LiteLLM registration not requested.",
    }
    registered_agent_url = ""

    if register_to_litellm:
        resolved_litellm_url = (litellm_url or settings.builder_litellm_base_url or "").rstrip("/")
        if not resolved_litellm_url:
            registration = {
                "status": "skipped",
                "message": "No LiteLLM URL configured; skipped registration.",
            }
        else:
            resolved_api_key = (
                litellm_api_key if litellm_api_key is not None else settings.builder_litellm_api_key
            )
            try:
                # deploy_mode is caller-supplied ("local" or "eks")

                if deploy_mode == "eks":
                    # Step 7a (EKS): create ALB Ingress and use the public hostname
                    ingress_yaml = _generate_ingress_yaml(
                        name=k8s_name,
                        namespace=namespace,
                        service_name=service_name,
                        agent_port=AGENT_DEFAULT_PORT,
                    )
                    _apply_yaml_kubectl(ingress_yaml)
                    # Give ALB time to provision
                    await asyncio.sleep(10)
                    ingress_host = _get_ingress_host(k8s_name, namespace)
                    eks_public_url = f"https://{ingress_host}/{k8s_name}"
                    probe_url = eks_public_url
                    url_for_litellm = agent_public_url or eks_public_url
                    logger.info(
                        f"   Ingress URL: {eks_public_url} (ALB hostname: {ingress_host})"
                    )
                else:
                    # Step 7a (local): persistent port-forward so a host-side LiteLLM
                    # proxy can reach the agent at http://localhost:<port>.  Kept alive
                    # past this request; torn down on redeploy or ASL shutdown.
                    local_port = ensure_agent_port_forward(
                        agent_id=agent_id,
                        service_name=service_name,
                        namespace=namespace,
                        agent_port=AGENT_DEFAULT_PORT,
                    )
                    # Let the forward bind before probing.
                    await asyncio.sleep(2)
                    probe_url = f"http://localhost:{local_port}"
                    url_for_litellm = agent_public_url or probe_url
                    logger.info(
                        f"   To test locally: kubectl port-forward service/{service_name} "
                        f"{local_port}:{AGENT_DEFAULT_PORT} -n {namespace}"
                    )

                response = await register_deployed_agent_litellm(
                    probe_url=probe_url,
                    registered_agent_url=url_for_litellm,
                    litellm_url=resolved_litellm_url,
                    litellm_api_key=resolved_api_key or "",
                    litellm_model_name=litellm_model_name,
                    health_timeout=health_timeout,
                )
                registered_agent_url = response.get("registered_agent_url", "")
                reg_extra: dict[str, Any] = {"response": response}
                if deploy_mode != "eks":
                    reg_extra["local_port"] = local_port  # type: ignore[assignment]
                registration = {
                    "status": "registered",
                    "litellm_url": resolved_litellm_url,
                    "registered_agent_url": registered_agent_url,
                    **reg_extra,
                }
            except Exception as exc:
                logger.error(f"LiteLLM registration failed for '{agent_id}': {exc}")
                if deploy_mode != "eks":
                    stop_agent_port_forward(agent_id)
                raise RuntimeError(
                    f"LiteLLM registration failed for '{agent_id}': {exc}"
                ) from exc

    return {
        "image_name": image_name,
        "deployment_name": deployment_name,
        "service_name": service_name,
        "namespace": namespace,
        "agent_url": agent_url,
        "registration": registration,
        "registered_agent_url": registered_agent_url,
    }


def _create_configmap_kubectl(name: str, namespace: str, data: dict[str, str]) -> None:
    """Create Kubernetes ConfigMap using kubectl.
    
    Args:
        name: ConfigMap name
        namespace: Kubernetes namespace
        data: Key-value pairs for ConfigMap
    """
    # Delete existing ConfigMap if present
    subprocess.run(
        ["kubectl", "delete", "configmap", name, "-n", namespace],
        capture_output=True,
        timeout=10
    )
    
    # Build kubectl create configmap command
    cmd = ["kubectl", "create", "configmap", name, "-n", namespace]
    
    for key, value in data.items():
        cmd.extend([f"--from-literal={key}={value}"])
    
    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            check=True,
            timeout=30
        )
        logger.info(f"✅ Created ConfigMap '{name}' in namespace '{namespace}'")
        
    except subprocess.CalledProcessError as e:
        logger.error(f"Failed to create ConfigMap: {e.stderr}")
        raise RuntimeError(f"Failed to create ConfigMap: {e.stderr}")


def _create_secret_kubectl(name: str, namespace: str, data: dict[str, str]) -> None:
    """Create Kubernetes Secret using kubectl.
    
    Args:
        name: Secret name
        namespace: Kubernetes namespace
        data: Key-value pairs for Secret
    """
    # Delete existing Secret if present
    subprocess.run(
        ["kubectl", "delete", "secret", name, "-n", namespace],
        capture_output=True,
        timeout=10
    )
    
    # Build kubectl create secret command
    cmd = ["kubectl", "create", "secret", "generic", name, "-n", namespace]
    
    for key, value in data.items():
        cmd.extend([f"--from-literal={key}={value}"])
    
    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            check=True,
            timeout=30
        )
        logger.info(f"✅ Created Secret '{name}' in namespace '{namespace}' with {len(data)} keys")
        
    except subprocess.CalledProcessError as e:
        logger.error(f"Failed to create Secret: {e.stderr}")
        raise RuntimeError(f"Failed to create Secret: {e.stderr}")


def _generate_deployment_yaml(
    name: str,
    namespace: str,
    image: str,
    port: int,
    agent_id: str,
    configmap_name: str | None = None,
    secret_name: str | None = None,
    cpu_request: str = K8S_CPU_REQUEST,
    memory_request: str = K8S_MEMORY_REQUEST,
    cpu_limit: str = K8S_CPU_LIMIT,
    memory_limit: str = K8S_MEMORY_LIMIT,
) -> str:
    """Render Kubernetes Deployment YAML from k8s_templates/deployment.yaml.j2."""
    template = _get_k8s_jinja_env().get_template("deployment.yaml.j2")
    return template.render(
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
    )


def _generate_service_yaml(
    name: str,
    namespace: str,
    port: int,
    agent_id: str,
) -> str:
    """Render Kubernetes Service YAML from k8s_templates/service.yaml.j2."""
    deployment_name = f"{agent_id}-deployment"
    template = _get_k8s_jinja_env().get_template("service.yaml.j2")
    return template.render(
        name=name,
        namespace=namespace,
        port=port,
        agent_id=agent_id,
        deployment_name=deployment_name,
    )


def _generate_ingress_yaml(
    name: str,
    namespace: str,
    service_name: str,
    agent_port: int,
    ingress_class: str = "alb",
) -> str:
    """Render Kubernetes Ingress YAML from k8s_templates/ingress.yaml.j2."""
    template = _get_k8s_jinja_env().get_template("ingress.yaml.j2")
    return template.render(
        name=name,
        namespace=namespace,
        service_name=service_name,
        agent_port=agent_port,
        ingress_class=ingress_class,
    )


def _get_ingress_host(name: str, namespace: str) -> str:
    """Retrieve the ALB hostname assigned to an Ingress resource.

    Args:
        name: Base name used in _generate_ingress_yaml (ingress name = {name}-ingress)
        namespace: Kubernetes namespace

    Returns:
        ALB hostname string

    Raises:
        RuntimeError: If kubectl cannot retrieve the hostname
    """
    ingress_name = f"{name}-ingress"
    try:
        result = subprocess.run(
            [
                "kubectl", "get", "ingress", ingress_name,
                "-n", namespace,
                "-o", "jsonpath={.status.loadBalancer.ingress[0].hostname}",
            ],
            capture_output=True,
            text=True,
            check=True,
            timeout=15,
        )
        hostname = result.stdout.strip()
        if not hostname:
            raise RuntimeError(
                f"ALB hostname not yet assigned to ingress '{ingress_name}' — "
                "the load balancer may still be provisioning"
            )
        return hostname
    except subprocess.CalledProcessError as e:
        raise RuntimeError(f"Failed to get ingress hostname: {e.stderr}") from e


def _apply_yaml_kubectl(yaml_content: str) -> None:
    """Apply Kubernetes YAML using kubectl.
    
    Args:
        yaml_content: YAML manifest as string
        
    Raises:
        RuntimeError: If kubectl apply fails
    """
    try:
        result = subprocess.run(
            ["kubectl", "apply", "-f", "-"],
            input=yaml_content,
            capture_output=True,
            text=True,
            check=True,
            timeout=30
        )
        logger.debug(f"kubectl apply output: {result.stdout}")
        
    except subprocess.CalledProcessError as e:
        logger.error(f"Failed to apply YAML: {e.stderr}")
        raise RuntimeError(f"Failed to apply YAML: {e.stderr}")


async def test_agent(
    agent_url: str,
    test_message: str,
    timeout: int = 60
) -> dict[str, Any]:
    """Test agent by sending an A2A JSON-RPC message directly to its public URL.

    Args:
        agent_url: Public URL of the agent (e.g. http://localhost:54210/)
        test_message: Text message to send to the agent
        timeout: HTTP timeout in seconds

    Returns:
        Dictionary with agent_url, request_message, response_text, raw_response

    Raises:
        RuntimeError: If the agent call fails
    """
    # Normalise: ensure URL ends with /
    base_url = agent_url.rstrip("/") + "/"

    # A2A JSON-RPC request (a2a-sdk v1.0, proto/gRPC-style dispatch)
    # Method:  "SendMessage"  (PascalCase — the v2 dispatcher maps gRPC method names)
    # Header:  "A2A-Version: 1.0"  (required; omitting it defaults to 0.3 which is rejected)
    # Payload: proto JSON field names (camelCase, ROLE_USER enum)
    a2a_request = {
        "jsonrpc": "2.0",
        "method": "SendMessage",
        "id": "test-request-1",
        "params": {
            "message": {
                "messageId": "test-msg-1",
                "role": "ROLE_USER",
                "parts": [
                    {"text": test_message}
                ]
            }
        }
    }

    logger.info(f"Sending A2A JSON-RPC request to {base_url}")

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(
                base_url,
                json=a2a_request,
                headers={
                    "Content-Type": "application/json",
                    "A2A-Version": "1.0",
                }
            )
            response.raise_for_status()
            response_data = response.json()

        # Extract response text from A2A proto JSON response.
        # Success shape: { "result": { "task": { ... } } }  or  { "result": { "message": { "parts": [...] } } }
        response_text = "No response text"

        if "result" in response_data:
            result = response_data["result"]
            candidate = result.get("message") or (result.get("task") or {}).get("status", {}).get("message")
            if candidate:
                for part in candidate.get("parts", []):
                    text_val = part.get("text")
                    if isinstance(text_val, str) and text_val:
                        response_text = text_val
                        break

        logger.info(f"✅ Agent test successful")
        logger.info(f"   Response: {response_text[:100]}{'...' if len(response_text) > 100 else ''}")

        return {
            "agent_url": base_url,
            "request_message": test_message,
            "response_text": response_text,
            "raw_response": response_data
        }

    except httpx.HTTPStatusError as e:
        logger.error(f"Agent returned HTTP error: {e.response.status_code}")
        logger.error(f"Response: {e.response.text}")
        raise RuntimeError(f"Agent HTTP error {e.response.status_code}: {e.response.text}")

    except httpx.TimeoutException:
        raise RuntimeError(f"Agent request timed out after {timeout} seconds")

    except Exception as e:
        logger.exception("Unexpected error testing agent")
        raise RuntimeError(f"Unexpected error: {str(e)}")

