#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
ASL_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
BUILD_SERVICE_DIR="$ASL_DIR/src/services/adaptive_agents/build-service"
DEPLOY_SERVICE_DIR="$ASL_DIR/src/services/adaptive_agents/deploy-service"
RUN_DIR="/tmp/asl-local-stack"
ASL_PID_FILE="$RUN_DIR/asl.pid"
MOCK_PID_FILE="$RUN_DIR/mock-openai.pid"
ASL_LOG="$RUN_DIR/asl.log"
MOCK_LOG="$RUN_DIR/mock-openai.log"

mkdir -p "$RUN_DIR"

export PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH"

start_if_missing() {
  local name="$1"
  local pid_file="$2"
  local log_file="$3"
  shift 3

  if [[ -f "$pid_file" ]]; then
    local pid
    pid=$(cat "$pid_file")
    if kill -0 "$pid" >/dev/null 2>&1; then
      echo "$name already running (pid=$pid)"
      return 0
    fi
    rm -f "$pid_file"
  fi

  nohup "$@" >"$log_file" 2>&1 &
  echo $! >"$pid_file"
  echo "Started $name (pid=$(cat "$pid_file"))"
}

echo "Starting Colima if needed..."
if ! colima status >/dev/null 2>&1; then
  colima start --cpu 4 --memory 8 --disk 60
fi

echo "Starting Minikube if needed..."
if ! minikube status >/dev/null 2>&1; then
  minikube start --driver=docker --cpus=2 --memory=6144 --wait=all
fi

echo "Starting local MinIO and registry..."
docker rm -f local-minio local-registry >/dev/null 2>&1 || true
docker run -d --name local-minio -p 9000:9000 -p 9001:9001 \
  -e MINIO_ROOT_USER=minioadmin \
  -e MINIO_ROOT_PASSWORD=minioadmin \
  minio/minio server /data --console-address ':9001' >/dev/null
docker run -d -p 5000:5000 --name local-registry registry:2 >/dev/null

echo "Ensuring MinIO bucket exists..."
docker run --rm --network host \
  -e MC_HOST_local=http://minioadmin:minioadmin@127.0.0.1:9000 \
  minio/mc mb -p local/riai-dev01-vscode-uploads >/dev/null 2>&1 || true

echo "Starting build-service..."
(
  cd "$BUILD_SERVICE_DIR"
  docker-compose up -d --build
)

echo "Starting deploy-service..."
(
  cd "$DEPLOY_SERVICE_DIR"
  docker-compose up -d --build
)

echo "Starting ASL..."
start_if_missing \
  "ASL" \
  "$ASL_PID_FILE" \
  "$ASL_LOG" \
  poetry -C "$ASL_DIR" run python3 "$ASL_DIR/start_server.py"

echo "Starting mock OpenAI service..."
start_if_missing \
  "mock-openai" \
  "$MOCK_PID_FILE" \
  "$MOCK_LOG" \
  poetry -C "$ASL_DIR" run uvicorn scripts.mock_openai_server:app --host 0.0.0.0 --port 4010

echo "Local adaptive-agent stack started."
echo "ASL log:  $ASL_LOG"
echo "Mock log: $MOCK_LOG"