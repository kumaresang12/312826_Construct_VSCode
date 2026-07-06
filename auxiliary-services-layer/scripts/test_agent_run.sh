#!/usr/bin/env bash
set -euo pipefail

# One-command wrapper for the A2A test runner.
# Usage:
#   ./scripts/test_agent_run.sh
#   ./scripts/test_agent_run.sh "Your test prompt"
#   SERVICE_NAME=adk-supply-chain-agent-01-service ./scripts/test_agent_run.sh "Your test prompt"
#   AGENT_URL=http://localhost:28080/ ./scripts/test_agent_run.sh "Your test prompt"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ASL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PYTHON_SCRIPT="$ASL_DIR/src/services/adaptive_agents/test_agent_run.py"

SERVICE_NAME="${SERVICE_NAME:-adk-supply-chain-agent-01-service}"
NAMESPACE="${NAMESPACE:-adaptive-agents}"
AGENT_URL="${AGENT_URL:-}"
MESSAGE="${1:-Give me a short supply chain optimization recommendation for delayed shipments.}"
TIMEOUT="${TIMEOUT:-60}"
LOCAL_PORT="${LOCAL_PORT:-}"

if [[ -n "$AGENT_URL" ]]; then
  python "$PYTHON_SCRIPT" \
    --agent-url "$AGENT_URL" \
    --prompt "$MESSAGE" \
    --timeout "$TIMEOUT"
else
  if [[ -n "$LOCAL_PORT" ]]; then
    python "$PYTHON_SCRIPT" \
      --service "$SERVICE_NAME" \
      --namespace "$NAMESPACE" \
      --local-port "$LOCAL_PORT" \
      --prompt "$MESSAGE" \
      --timeout "$TIMEOUT"
  else
    python "$PYTHON_SCRIPT" \
      --service "$SERVICE_NAME" \
      --namespace "$NAMESPACE" \
      --prompt "$MESSAGE" \
      --timeout "$TIMEOUT"
  fi
fi
