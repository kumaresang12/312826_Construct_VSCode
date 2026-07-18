"""Factory that returns the correct DeployBackend for the requested deploy mode."""

from .base import DeployBackend
from .script_driven import ScriptDrivenBackend

# Backend registry: ALL modes use ScriptDrivenBackend
# Platform-specific logic lives entirely in scripts/{mode}/ directories
_BACKENDS: dict[str, callable] = {
    "local": lambda: ScriptDrivenBackend("local"),
    "eks": lambda: ScriptDrivenBackend("eks"),
    # Future production platforms — just add a line, no Python changes needed:
    # "aks": lambda: ScriptDrivenBackend("aks"),
    # "ecs": lambda: ScriptDrivenBackend("ecs"),
}


def get_backend(mode: str) -> DeployBackend:
    """Return an instantiated backend for *mode*.

    Raises ValueError for unknown modes so callers get an actionable message
    rather than a KeyError traceback.
    """
    factory = _BACKENDS.get(mode)
    if factory is None:
        supported = ", ".join(f"'{m}'" for m in _BACKENDS)
        raise ValueError(f"Unknown deploy mode '{mode}'. Supported: {supported}")

    return factory()
