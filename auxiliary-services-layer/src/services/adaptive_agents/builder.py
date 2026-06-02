"""Core builder logic for adaptive agent generation.

Lifted from POC builder implementation and adapted for ASL integration.
"""

import json
import logging
import os
import re
import shutil
from pathlib import Path
from string import Template
from typing import Any

from app.core.config import settings

logger = logging.getLogger(__name__)

# Directory paths
BASE_DIR = Path(__file__).resolve().parent
TEMPLATE_DIR = BASE_DIR / "templates"  # services/adaptive_agents/templates
ROOT_DIR = BASE_DIR.parent.parent.parent  # auxiliary-services-layer root

# Constants
DEFAULT_MODEL_NAME = settings.builder_litellm_default_model
DEFAULT_MODEL_TEMPERATURE = 0
DEFAULT_ENV_VARS_REQUIRED = [
    "LITELLM_API_KEY",
    "LITELLM_BASE_URL",
    "LITELLM_DEFAULT_MODEL",
]
DEFAULT_A2A_INPUT_MODES = ["text", "text/plain"]
DEFAULT_A2A_OUTPUT_MODES = ["text", "text/plain"]
DEFAULT_A2A_STREAMING = True
DEFAULT_A2A_PUSH_NOTIFICATIONS = False
DEFAULT_AGENT_DEPENDENCIES = [
    "a2a-sdk",
    "fastapi",
    "uvicorn",
    "httpx",
    "python-dotenv",
    "sse-starlette",
    "langchain-litellm",
    "langgraph",
    "pydantic",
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
        "skill",
        "runtime",
    ]
    missing = [field for field in required if field not in config]
    if missing:
        raise ValueError(f"Missing required config fields: {missing}")

    required_sections = {
        "agent": ["id", "domain", "name", "description"],
        "server": ["bind_host", "public_host", "port"],
        "skill": ["id", "name", "description", "tags", "examples"],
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

    assert_identifier(config["agent"]["id"], "agent id")
    assert_identifier(config["agent"]["domain"], "agent domain")
    assert_identifier(config["skill"]["id"], "skill id")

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
    return f"{settings.builder_output_dir}/{config['agent']['id']}"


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
    """
    shutil.copytree(TEMPLATE_DIR, output_dir, dirs_exist_ok=True)

    replacements = build_replacements(config)
    render_templates(output_dir, replacements)
    write_tools_file(output_dir / "app" / "tools.py", config.get("tools", []))
    write_env_file(output_dir)
    write_env_example_file(output_dir)


def build_replacements(config: dict[str, Any]) -> dict[str, str]:
    """Build template variable replacements from config.
    
    Args:
        config: Agent configuration dictionary
        
    Returns:
        Dictionary mapping template variable names to string values
    """
    agent = config["agent"]
    server = config["server"]
    skill = config["skill"]
    runtime = config["runtime"]
    provider = agent.get("provider", {})

    return {
        "CONFIG_VERSION": repr("1.0"),
        "TEMPLATE_VERSION": repr("0.1.0"),
        "PROJECT_NAME": project_name_from_config(config),
        "AGENT_ID": repr(agent["id"]),
        "AGENT_DOMAIN": repr(agent["domain"]),
        "AGENT_CARD_NAME": agent["name"],
        "AGENT_CARD_DESCRIPTION": agent["description"],
        "AGENT_VERSION": "1.0.0",
        "PROVIDER_ORGANIZATION": provider.get("organization", ""),
        "PROVIDER_URL": provider.get("url", ""),
        "BIND_HOST": repr(server.get("bind_host", "0.0.0.0")),
        "PUBLIC_HOST": repr(server.get("public_host", "localhost")),
        "PORT": str(server["port"]),
        "MODEL_NAME": DEFAULT_MODEL_NAME,
        "MODEL_TEMPERATURE": str(DEFAULT_MODEL_TEMPERATURE),
        "SYSTEM_PROMPT": repr(runtime["system_prompt"]),
        "SKILL_ID": skill["id"],
        "SKILL_NAME": skill["name"],
        "SKILL_DESCRIPTION": repr(skill["description"]),
        "SKILL_TAGS": repr(skill.get("tags", [])),
        "SKILL_EXAMPLES": repr(skill.get("examples", [])),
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
    content = "\n".join(imports + functions + [f"TOOLS = [{tool_names}]\n"])
    path.write_text(content, encoding="utf-8")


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


def write_env_file(output_dir: Path) -> None:
    """Write a .env file with BUILDER_LITELLM_* vars for docker-compose.
    
    Args:
        output_dir: Output agent directory
    """
    base_url = settings.builder_litellm_base_url
    if base_url and "localhost" in base_url:
        base_url = base_url.replace("localhost", "host.docker.internal")
    
    values = {
        "BUILDER_LITELLM_BASE_URL": base_url,
        "BUILDER_LITELLM_API_KEY": settings.builder_litellm_api_key,
        "BUILDER_LITELLM_DEFAULT_MODEL": settings.builder_litellm_default_model,
    }
    lines = [f'{name}={value}' for name, value in values.items() if value]
    env_path = output_dir / ".env"
    env_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def write_env_example_file(output_dir: Path) -> None:
    """Write a .env.example with placeholder comments for operators.
    
    Args:
        output_dir: Output agent directory
    """
    content = (
        "# Copy this file to .env and fill in your values before running the agent.\n"
        "\n"
        "# URL of the LiteLLM proxy (use host.docker.internal when running inside Docker)\n"
        "# Note: docker-compose.yml expects BUILDER_LITELLM_* prefix\n"
        "BUILDER_LITELLM_BASE_URL=http://host.docker.internal:4000\n"
        "\n"
        "# API key configured on your LiteLLM proxy (master_key in litellm_config.yaml)\n"
        "BUILDER_LITELLM_API_KEY=sk-local-test\n"
        "\n"
        "# Model name as registered in LiteLLM (must match a model_name entry in litellm_config.yaml)\n"
        f"BUILDER_LITELLM_DEFAULT_MODEL={DEFAULT_MODEL_NAME}\n"
    )
    (output_dir / ".env.example").write_text(content, encoding="utf-8")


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


def create_agent(config: dict[str, Any], overwrite: bool = False) -> dict[str, str]:
    """Create a new agent from configuration.
    
    Args:
        config: Agent configuration dictionary
        overwrite: If True, overwrite existing agent folder; if False, raise error if exists
        
    Returns:
        Dictionary with output_folder, output_path, agent_url, docker_image
        
    Raises:
        ValueError: If config validation fails
        RuntimeError: If output directory is invalid or already exists (when overwrite=False)
    """
    validate_config(config)
    
    output_folder = output_folder_from_config(config)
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
    
    output_dir.mkdir(parents=True, exist_ok=False)
    render_agent(config, output_dir)
    
    agent_url = f"http://{config['server']['public_host']}:{config['server']['port']}"
    docker_image = project_name_from_config(config)
    
    logger.info(f"✅ Agent created: {output_folder}")
    
    return {
        "output_folder": output_folder,
        "output_path": str(output_dir),
        "agent_url": agent_url,
        "docker_image": docker_image,
    }
