"""
ASL startup script — mirrors the pattern used by Integration Hub.

Adds src/ to sys.path so all `from app.*` and `from auth.*` imports resolve
correctly regardless of the working directory uvicorn is launched from.

Usage:
    python3 start_server.py
"""

import os
import sys
from pathlib import Path

# Ensure src/ is on the module search path before any app imports
src_path = Path(__file__).parent / "src"
if str(src_path) not in sys.path:
    sys.path.insert(0, str(src_path))

from dotenv import load_dotenv

# Load .env from the project root — override=True ensures .env always wins
# over any stale values that may be exported in the shell environment.
load_dotenv(Path(__file__).parent / ".env", override=True)

import uvicorn

if __name__ == "__main__":
    host = os.getenv("SERVER_HOST", "0.0.0.0")
    port = int(os.getenv("SERVER_PORT", "8001"))
    reload = os.getenv("APP_RELOAD", "false").lower() == "true"
    log_level = os.getenv("LOG_LEVEL", "info").lower()

    print(f"Starting Canvas Extension ASL on {host}:{port} (reload={reload})")
    uvicorn.run(
        "app.main:app",
        host=host,
        port=port,
        reload=reload,
        log_level=log_level,
    )
