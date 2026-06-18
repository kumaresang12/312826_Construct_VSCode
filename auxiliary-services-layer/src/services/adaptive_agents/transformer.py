"""Transformer for converting A2A AgentCard to builder CreateAgentRequest.

Integration Hub sends complete A2A AgentCards with all fields pre-validated.
This module performs simple structural transformation (1:1 field mapping).
"""

import logging
import re
from typing import Any
from urllib.parse import urlparse

logger = logging.getLogger(__name__)


def _to_skill_id(value: str) -> str:
    """Coerce an arbitrary string into a valid Python identifier for a skill id.

    Integration Hub may send ids like "data-analyst" (kebab-case) or omit the id
    entirely, in which case we derive one from the skill name. Non-identifier
    characters are collapsed to underscores and a leading prefix is added when the
    result would not start with a letter or underscore.
    """
    ident = re.sub(r"\W+", "_", (value or "").strip()).strip("_")
    if not ident:
        return "skill"
    if not re.match(r"^[A-Za-z_]", ident):
        ident = f"skill_{ident}"
    return ident


def agentcard_to_create_request(agent_card: dict[str, Any]) -> dict[str, Any]:
    """Transform A2A AgentCard to builder config format.
    
    Integration Hub guarantees all required fields are present and validated:
    - id: valid Python identifier (kebab-case converted to snake_case automatically)
    - domain: valid Python identifier (kebab-case converted to snake_case automatically)
    - port: available port number
    - systemPrompt: complete prompt text
    - runtime_secrets: optional dict with LLM model and provider credentials
    
    This function performs field mapping and sanitizes IDs to ensure Python identifier compatibility.
    Any hyphens in IDs are automatically converted to underscores.
    
    Args:
        agent_card: Complete A2A AgentCard from Integration Hub
        
    Returns:
        Dictionary in builder config format ready for CreateAgentRequest
        
    Raises:
        KeyError: If required fields are missing from agent_card
        ValueError: If URL parsing fails or data is malformed
    """
    try:
        # Extract server info from supportedInterfaces
        # supportedInterfaces is an array of objects with {url, protocol} fields
        interface = agent_card["supportedInterfaces"][0]
        interface_url = interface["url"] if isinstance(interface, dict) else interface
        parsed = urlparse(interface_url)
        public_host = parsed.hostname or "localhost"
        port = parsed.port or 8000
        
        # Map every skill from the array. Each skill keeps its own id, name,
        # description, tags and examples so the agent advertises all of them in
        # its A2A AgentCard (and therefore in LiteLLM after registration).
        raw_skills = agent_card["skills"]
        if not raw_skills:
            raise ValueError("AgentCard must define at least one skill")

        skills: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for index, raw_skill in enumerate(raw_skills):
            # Prefer the provided id; fall back to the skill name when absent.
            skill_id = _to_skill_id(raw_skill.get("id") or raw_skill["name"])
            # Guarantee uniqueness so two skills never collide in the AgentCard.
            base_id = skill_id
            suffix = 1
            while skill_id in seen_ids:
                skill_id = f"{base_id}_{suffix}"
                suffix += 1
            seen_ids.add(skill_id)

            skills.append(
                {
                    "id": skill_id,
                    "name": raw_skill["name"],
                    "description": raw_skill["description"],
                    "tags": raw_skill.get("tags", []),
                    "examples": raw_skill.get("examples", []),
                }
            )

        # Sanitize IDs: full coercion to valid Python identifiers (same logic as _to_skill_id).
        # IH may send values like "data-analyst" or "General AI" — strip all non-word chars.
        agent_id = _to_skill_id(agent_card["id"]) or "agent"
        domain = _to_skill_id(agent_card["domain"]) or "general"

        # Build config in format expected by builder
        config = {
            "agent": {
                "id": agent_id,
                "domain": domain,
                "name": agent_card["name"],
                "description": agent_card["description"],
                "provider": agent_card.get("provider", {}),
            },
            "server": {
                "bind_host": "0.0.0.0",
                "public_host": public_host,
                "port": port,
            },
            "skills": skills,
            "runtime": {
                "system_prompt": agent_card["systemPrompt"],
            },
            "runtime_secrets": agent_card.get("runtime_secrets", {}),
            "tools": agent_card.get("tools", []),
        }
        
        logger.info(
            f"Transformed AgentCard to config: agent_id={agent_id}, "
            f"port={config['server']['port']}"
        )
        
        return {
            "config": config,
            "overwrite": agent_card.get("overwrite", False),
        }
        
    except (KeyError, IndexError) as e:
        logger.error(f"Missing required field in AgentCard: {e}")
        logger.debug(f"AgentCard structure: {agent_card}")
        raise ValueError(f"Invalid AgentCard structure: missing {e}") from e
    except Exception as e:
        logger.exception("Unexpected error transforming AgentCard")
        raise ValueError(f"Failed to transform AgentCard: {e}") from e
