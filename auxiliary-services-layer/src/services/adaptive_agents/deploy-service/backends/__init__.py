"""Factory that returns the correct DeployBackend for the requested deploy mode."""

from .base import DeployBackend
from .eks import EKSBackend
from .eks_python import EKSPythonBackend
from .local import MinikubeBackend

_BACKENDS: dict[str, type[DeployBackend]] = {
    "local": MinikubeBackend,
    "eks": EKSBackend,
    "eks_python": EKSPythonBackend,
}


def get_backend(mode: str) -> DeployBackend:
    """Return an instantiated backend for *mode*.

    Raises ValueError for unknown modes so callers get an actionable message
    rather than a KeyError traceback.
    """
    cls = _BACKENDS.get(mode)
    if cls is None:
        supported = ", ".join(f"'{m}'" for m in _BACKENDS)
        raise ValueError(f"Unknown deploy mode '{mode}'. Supported: {supported}")
    return cls()
