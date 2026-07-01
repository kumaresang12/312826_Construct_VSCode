#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
ASL_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
BUILD_SERVICE_DIR="$ASL_DIR/src/services/adaptive_agents/build-service"
DEPLOY_SERVICE_DIR="$ASL_DIR/src/services/adaptive_agents/deploy-service"
RUN_DIR="/tmp/asl-local-stack"

export PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH"

stop_pid_file() {
  local name="$1"
  local pid_file="$2"
  if [[ ! -f "$pid_file" ]]; then
    return 0
  fi
  local pid
  pid=$(cat "$pid_file")
  if kill -0 "$pid" >/dev/null 2>&1; then
    kill "$pid" >/dev/null 2>&1 || true
    echo "Stopped $name (pid=$pid)"
  fi
  rm -f "$pid_file"
}

stop_pid_file "ASL" "$RUN_DIR/asl.pid"
stop_pid_file "mock-openai" "$RUN_DIR/mock-openai.pid"

pkill -f 'scripts.mock_openai_server:app' >/dev/null 2>&1 || true
pkill -f 'start_server.py' >/dev/null 2>&1 || true

(
  cd "$BUILD_SERVICE_DIR"
  docker-compose down || true
)

(
  cd "$DEPLOY_SERVICE_DIR"
  docker-compose down || true
)

docker rm -f local-minio local-registry >/dev/null 2>&1 || true

echo "Local adaptive-agent stack stopped."