#!/usr/bin/env bash
set -euo pipefail

# One-command wrapper for the A2A test runner.
# Usage:
#   ./scripts/test_agent_run.sh
#   ./scripts/test_agent_run.sh "Your test prompt"
#   AGENT_URL=http://localhost:28080/ ./scripts/test_agent_run.sh "Your test prompt"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ASL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PYTHON_SCRIPT="$ASL_DIR/src/services/adaptive_agents/test_agent_run.py"

AGENT_URL="${AGENT_URL:-http://localhost:28080/}"
MESSAGE="${1:-Give me a short supply chain optimization recommendation for delayed shipments.}"
TIMEOUT="${TIMEOUT:-60}"

python "$PYTHON_SCRIPT" \
  --agent-url "$AGENT_URL" \
  --message "$MESSAGE" \
  --timeout "$TIMEOUT"
