"""Core builder logic for adaptive agent generation.

Lifted from POC builder implementation and adapted for ASL integration.
"""

import asyncio
import json
import logging
import os
import re
import shutil
from pathlib import Path
from string import Template
from typing import Any

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

# Directory paths
BASE_DIR = Path(__file__).resolve().parent
TEMPLATE_DIR = BASE_DIR / "templates"      # LangGraph templates
ADK_TEMPLATE_DIR = BASE_DIR / "templates-adk"  # Google ADK templates
ROOT_DIR = BASE_DIR.parent.parent.parent  # auxiliary-services-layer root

# Fixed output directory for generated agents, relative to ROOT_DIR.
# Hardcoded (not configurable) — agents live under tmp/ so they are treated as
# disposable build artifacts.
BUILDER_OUTPUT_DIR = "tmp/agents"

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
DEFAULT_ADK_AGENT_DEPENDENCIES = [
    "a2a-sdk==1.0.3",
    "fastapi",
    "uvicorn",
    "httpx",
    "python-dotenv",
    "sse-starlette",
    "google-adk[extensions]>=1.0.0",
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


def render_agent(config: dict[str, Any], output_dir: Path, framework: str = "langgraph") -> None:
    """Generate a complete agent from config by copying template and rendering placeholders.

    Args:
        config: Agent configuration dictionary
        output_dir: Destination folder for generated agent
        framework: "langgraph" (default) or "adk"

    This function:
    1. Copies template directory to output_dir
    2. Renders all .tmpl files with config values
    3. Generates tools.py from tool definitions
    4. Writes .env and .env.example files
    5. Writes config.json for metadata
    """
    template_dir = ADK_TEMPLATE_DIR if framework == "adk" else TEMPLATE_DIR
    shutil.copytree(template_dir, output_dir)

    replacements = build_replacements(config, framework)
    render_templates(output_dir, replacements)
    tools_content = build_tools_content_adk(config.get("tools", [])) if framework == "adk" else build_tools_content(config.get("tools", []))
    (output_dir / "app" / "tools.py").write_text(tools_content, encoding="utf-8")
    write_env_file(output_dir, config)
    write_env_example_file(output_dir, framework)
    write_config_file(output_dir, config)


def render_agent_to_memory(config: dict[str, Any], framework: str = "langgraph") -> dict[str, str]:
    """Generate all agent files in memory without touching the filesystem.

    Walks the template directory, renders .tmpl files with config substitutions,
    then adds the dynamically generated files (tools.py, .env, .env.example,
    config.json) — mirroring exactly what render_agent() writes to disk.

    Args:
        config: Agent configuration dictionary
        framework: "langgraph" (default) or "adk"

    Returns:
        Mapping of relative path (POSIX string) → file content, ready for
        streaming to S3 via stream_agent_files().
    """
    template_dir = ADK_TEMPLATE_DIR if framework == "adk" else TEMPLATE_DIR
    files: dict[str, str] = {}
    replacements = build_replacements(config, framework)

    for template_path in sorted(template_dir.rglob("*")):
        if not template_path.is_file():
            continue
        relative = template_path.relative_to(template_dir)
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
    tools_builder = build_tools_content_adk if framework == "adk" else build_tools_content
    files["app/tools.py"] = tools_builder(config.get("tools", []))
    files[".env"] = build_env_content(config)
    files[".env.example"] = build_env_example_content(framework)
    files["config.json"] = build_config_json_content(config)

    return files


def build_replacements(config: dict[str, Any], framework: str = "langgraph") -> dict[str, str]:
    """Build template variable replacements from config.

    Args:
        config: Agent configuration dictionary
        framework: "langgraph" (default) or "adk"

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

    deps = DEFAULT_ADK_AGENT_DEPENDENCIES if framework == "adk" else DEFAULT_AGENT_DEPENDENCIES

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
        "DEPENDENCIES": format_dependencies(deps),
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


# ── ADK Tool Generation ──────────────────────────────────────────────────────


def build_tools_content_adk(tools: list[dict[str, Any]]) -> str:
    """Return tools.py file content as a string for Google ADK agents.

    ADK tools are plain Python functions — no @tool decorator is needed.
    The function signature + docstring provide the schema to the ADK runner.
    """
    imports = [
        "from typing import Any",
        "",
        "import httpx",
        "",
        "",
    ]
    functions = [render_tool_adk(tool_config) for tool_config in tools]
    tool_names = ", ".join(tool["name"] for tool in tools)
    return "\n".join(imports + functions + [f"TOOLS = [{tool_names}]\n"])


def render_tool_adk(tool_config: dict[str, Any]) -> str:
    """Generate a plain Python function for a single ADK tool definition.

    ADK discovers tools from function signatures and docstrings — no decorator
    is required, unlike LangChain's @tool approach.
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
            f"def {name}({signature}) -> Any:",
            f'    """{description}"""',
            '    raise NotImplementedError("Tool implementation required.")',
            "",
            "",
        ]
    )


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
    google_api_key = runtime_secrets.get("GOOGLE_API_KEY", "")
    google_cloud_project = runtime_secrets.get("GOOGLE_CLOUD_PROJECT", "")
    google_cloud_location = runtime_secrets.get("GOOGLE_CLOUD_LOCATION", "")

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
        "# Google AI / Vertex AI credentials (ADK agents)\n"
        f"GOOGLE_API_KEY={google_api_key}\n"
        f"GOOGLE_CLOUD_PROJECT={google_cloud_project}\n"
        f"GOOGLE_CLOUD_LOCATION={google_cloud_location}\n"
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


def build_env_example_content(framework: str = "langgraph") -> str:
    """Return .env.example file content as a string."""
    google_section = (
        "\n"
        "# Google AI / Vertex AI credentials (for ADK agents with Gemini models)\n"
        "GOOGLE_API_KEY=your-google-api-key\n"
        "# For Vertex AI (instead of Google AI Studio)\n"
        "GOOGLE_CLOUD_PROJECT=your-gcp-project-id\n"
        "GOOGLE_CLOUD_LOCATION=us-central1\n"
    ) if framework == "adk" else ""

    return (
        "# Copy this file to .env and fill in your values before running the agent.\n"
        "\n"
        "# LLM Configuration\n"
        f"LLM_MODEL={DEFAULT_MODEL_NAME}\n"
        "LLM_API_KEY=your-api-key-here\n"
        "# Optional for custom OpenAI-compatible endpoints\n"
        "LLM_API_BASE=\n"
        f"{google_section}"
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


def write_env_example_file(output_dir: Path, framework: str = "langgraph") -> None:
    """Write a .env.example with placeholder comments for operators."""
    (output_dir / ".env.example").write_text(build_env_example_content(framework), encoding="utf-8")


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
    agent_framework: str = "langgraph",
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
        agent_framework:     "langgraph" (default) or "adk" — selects the template set
                             and dependency list for the generated agent.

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
        files = render_agent_to_memory(config, framework=agent_framework)
        s3_prefix = stream_agent_tarball(files, agent_id, user_id)
        logger.info(f"✅ Agent streamed to S3: {s3_prefix} (framework={agent_framework})")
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

    render_agent(config, output_dir, framework=agent_framework)

    if store_s3:
        from services.file_uploads.s3_service import upload_agent_tarball
        s3_prefix = upload_agent_tarball(output_dir, agent_id, user_id)
        shutil.rmtree(output_dir)
        logger.info(f"🗑️  Removed tmp folder after S3 upload: {output_folder}")

    logger.info(f"✅ Agent created: {output_folder} (framework={agent_framework})")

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
    storage_endpoint = settings.s3_endpoint_url or "aws-default"
    
    logger.info(f"[BUILD] Calling Build Service for agent '{agent_id}', build_id '{build_id}'")
    logger.info(f"[BUILD] Image ref: {image_ref}")
    logger.info(f"[BUILD] Object URI: s3://{settings.s3_bucket_name}/{s3_key}")
    logger.info(f"[BUILD] Storage endpoint: {storage_endpoint}")
    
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


# ── Deploy-Service caller ─────────────────────────────────────────────────────


async def deploy_agent_via_service(
    agent_id: str,
    image_name: str,
    namespace: str | None = None,
    deploy_mode: str | None = None,
    runtime_secrets: dict[str, str] | None = None,
    env_config: dict[str, str] | None = None,
    register_to_litellm: bool = True,
    litellm_url: str | None = None,
    litellm_api_key: str | None = None,
    litellm_model_name: str | None = None,
    agent_public_url: str | None = None,
    health_timeout: int = 120,
) -> dict[str, Any]:
    """Deploy agent to Kubernetes via the Deploy Service.

    CRITICAL ISOLATION: ASL never runs kubectl or touches the K8s cluster.
    All deployment operations happen in a separate Deploy Service
    process/container that owns kubectl access.

    Args:
        agent_id: Agent ID (K8s resource names are derived from this)
        image_name: Full image reference from the /build endpoint
        namespace: Kubernetes namespace (default: adaptive-agents)
        deploy_mode: "local" (Minikube + port-forward) or "eks" (ALB Ingress)
        runtime_secrets: Credentials injected as a K8s Secret (LLM keys, etc.)
        env_config: Non-secret config injected as a K8s ConfigMap
        register_to_litellm: Whether to register the agent with LiteLLM after deploy
        litellm_url: LiteLLM proxy base URL
        litellm_api_key: Bearer token for the LiteLLM admin API
        litellm_model_name: Model alias to register in LiteLLM
        agent_public_url: Override for the URL stored in LiteLLM
        health_timeout: Seconds to wait for pod readiness before registration

    Returns:
        Dictionary with deployment_name, service_name, agent_url, registration

    Raises:
        RuntimeError: If the Deploy Service call fails or is unreachable
    """
    namespace = namespace or settings.deploy_default_namespace
    deploy_mode = deploy_mode or settings.deploy_default_mode
    logger.info("[DEPLOY] Calling Deploy Service for agent '%s'", agent_id)
    try:
        async with httpx.AsyncClient(timeout=600.0) as client:
            response = await client.post(
                f"{settings.deploy_service_url}/deploy",
                json={
                    "agent_id": agent_id,
                    "image_name": image_name,
                    "namespace": namespace,
                    "deploy_mode": deploy_mode,
                    "runtime_secrets": runtime_secrets,
                    "env_config": env_config,
                    "register_to_litellm": register_to_litellm,
                    "litellm_url": litellm_url,
                    "litellm_api_key": litellm_api_key,
                    "litellm_model_name": litellm_model_name,
                    "agent_public_url": agent_public_url,
                    "health_timeout": health_timeout,
                },
            )
            response.raise_for_status()
            result = response.json()
            logger.info("[DEPLOY] ✅ Deploy Service succeeded: deployment=%s", result.get("deployment_name"))
            return result
    except httpx.HTTPStatusError as e:
        error_detail = e.response.text
        logger.error("[DEPLOY] ❌ Deploy Service returned error: %s", error_detail)
        raise RuntimeError(f"Deploy Service failed: {error_detail}") from e
    except httpx.RequestError as e:
        logger.error("[DEPLOY] ❌ Failed to connect to Deploy Service: %s", e)
        raise RuntimeError(
            f"Deploy Service unreachable at {settings.deploy_service_url}: {e}"
        ) from e
    except Exception as e:
        logger.error("[DEPLOY] ❌ Unexpected error calling Deploy Service: %s", e)
        raise RuntimeError(f"Deploy failed: {e}") from e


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

