"""Transformer for converting A2A AgentCard to builder CreateAgentRequest.

Integration Hub sends complete A2A AgentCards with all fields pre-validated.
This module performs simple structural transformation (1:1 field mapping).
"""

import logging
from typing import Any
from urllib.parse import urlparse

logger = logging.getLogger(__name__)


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
        
        # Extract skill (use first skill from array)
        skill = agent_card["skills"][0]
        
        # Sanitize IDs: Convert kebab-case to snake_case for Python identifier compatibility
        # Integration Hub may send IDs like "data-analyst" which need to become "data_analyst"
        agent_id = agent_card["id"].replace("-", "_")
        domain = agent_card["domain"].replace("-", "_")
        skill_id = skill["id"].replace("-", "_")
        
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
            "skill": {
                "id": skill_id,
                "name": skill["name"],
                "description": skill["description"],
                "tags": skill.get("tags", []),
                "examples": skill.get("examples", []),
            },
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
