#!/usr/bin/env bash
set -euo pipefail

# Ensure common Homebrew location is available when scripts are run from clean shells.
export PATH="/opt/homebrew/bin:$PATH"

ASL_URL="${ASL_URL:-http://localhost:8001}"
OUT_DIR="${OUT_DIR:-/tmp/asl-framework-experiments-$(date +%Y%m%d-%H%M%S)}"
TEST_MESSAGE="${TEST_MESSAGE:-Give a short one-line status response for interoperability testing.}"
LLM_API_BASE_FOR_PODS="${LLM_API_BASE_FOR_PODS:-http://host.minikube.internal:4010/v1}"

mkdir -p "$OUT_DIR"

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_cmd curl
require_cmd jq
require_cmd kubectl

health_json="$(curl -fsS "$ASL_URL/v1/health")"
echo "$health_json" | jq '.' > "$OUT_DIR/asl_health.json"

build_create_payload() {
  local framework="$1"
  local agent_id="$2"
  local port="8000"
  cat <<JSON
{
  "agent_framework": "$framework",
  "overwrite": true,
  "store_s3": true,
  "in_memory_rendering": true,
  "config": {
    "agent": {
      "id": "$agent_id",
      "domain": "adaptive_agents",
      "name": "Comparable ${framework} Agent",
      "description": "Comparable adaptive-agent implementation for ${framework}"
    },
    "server": {
      "bind_host": "0.0.0.0",
      "public_host": "localhost",
      "port": $port
    },
    "skills": [
      {
        "id": "interop_probe",
        "name": "Interoperability Probe",
        "description": "Returns concise responses for A2A compatibility checks",
        "tags": ["interop", "a2a", "$framework"],
        "examples": ["Say hello for framework interop testing"]
      }
    ],
    "runtime": {
      "system_prompt": "You are a concise interoperability test agent. Reply in one short sentence."
    },
    "runtime_secrets": {
      "LLM_MODEL": "openai/gpt-4o-mini",
      "LLM_API_BASE": "$LLM_API_BASE_FOR_PODS",
      "LLM_API_KEY": "sk-local-test"
    },
    "tools": []
  }
}
JSON
}

local_port_for_framework() {
  local framework="$1"
  case "$framework" in
    langgraph)
      echo "19111"
      ;;
    adk)
      echo "19112"
      ;;
    openai_agents)
      echo "19113"
      ;;
    semantic_kernel)
      echo "19114"
      ;;
    *)
      echo "Unsupported framework: $framework" >&2
      return 1
      ;;
  esac
}

run_framework() {
  local framework="$1"
  local run_dir="$OUT_DIR/$framework"
  local ts
  ts="$(date +%s)"
  local agent_id="cmp_${framework}_${ts}"
  mkdir -p "$run_dir"

  echo "=== [$framework] create ==="
  create_resp="$(build_create_payload "$framework" "$agent_id" | curl -fsS -X POST "$ASL_URL/v1/adaptive-agents/create" -H 'Content-Type: application/json' --data @-)"
  echo "$create_resp" | jq '.' > "$run_dir/create.json"

  echo "=== [$framework] build ==="
  build_resp="$(curl -fsS -X POST "$ASL_URL/v1/adaptive-agents/build" -H 'Content-Type: application/json' -d "{\"agent_id\":\"$agent_id\"}")"
  echo "$build_resp" | jq '.' > "$run_dir/build.json"
  image_name="$(echo "$build_resp" | jq -r '.image_name')"

  if command -v minikube >/dev/null 2>&1; then
    echo "=== [$framework] minikube image load ==="
    minikube image load "$image_name"
  fi

  echo "=== [$framework] deploy ==="
  deploy_resp="$(curl -fsS -X POST "$ASL_URL/v1/adaptive-agents/deploy" -H 'Content-Type: application/json' -d "{\"agent_id\":\"$agent_id\",\"image_name\":\"$image_name\",\"deploy_mode\":\"local\",\"register_to_litellm\":false}")"
  echo "$deploy_resp" | jq '.' > "$run_dir/deploy.json"
  service_name="$(echo "$deploy_resp" | jq -r '.service_name')"
  local_port="$(local_port_for_framework "$framework")"

  echo "=== [$framework] local port-forward ==="
  pf_log="$run_dir/port_forward.log"
  kubectl -n adaptive-agents port-forward "svc/$service_name" "$local_port:8000" >"$pf_log" 2>&1 &
  pf_pid=$!

  cleanup_port_forward() {
    if kill -0 "$pf_pid" >/dev/null 2>&1; then
      kill "$pf_pid" >/dev/null 2>&1 || true
      wait "$pf_pid" 2>/dev/null || true
    fi
  }

  for _ in $(seq 1 30); do
    if curl -fsS "http://localhost:$local_port/health" >/dev/null 2>&1; then
      break
    fi
    if ! kill -0 "$pf_pid" >/dev/null 2>&1; then
      echo "Port-forward exited early. Log:" >&2
      cat "$pf_log" >&2
      cleanup_port_forward
      return 1
    fi
    echo "Waiting for localhost:$local_port health..."
  done

  if ! curl -fsS "http://localhost:$local_port/health" >/dev/null 2>&1; then
    echo "Timed out waiting for localhost:$local_port health" >&2
    cleanup_port_forward
    return 1
  fi

  agent_url="http://localhost:$local_port/"

  echo "=== [$framework] test via ASL test endpoint ==="
  test_resp="$(curl -fsS -X POST "$ASL_URL/v1/adaptive-agents/test" -H 'Content-Type: application/json' -d "{\"agent_url\":\"$agent_url\",\"test_message\":\"$TEST_MESSAGE\",\"timeout\":120}")"
  echo "$test_resp" | jq '.' > "$run_dir/test_via_asl.json"

  echo "=== [$framework] direct A2A JSON-RPC probe ==="
  rpc_resp="$(curl -fsS -X POST "$agent_url" -H 'Content-Type: application/json' -H 'A2A-Version: 1.0' -d "{\"jsonrpc\":\"2.0\",\"method\":\"SendMessage\",\"id\":\"$framework-direct-1\",\"params\":{\"message\":{\"messageId\":\"$framework-msg-1\",\"role\":\"ROLE_USER\",\"parts\":[{\"text\":\"$TEST_MESSAGE\"}]}}}")"
  echo "$rpc_resp" | jq '.' > "$run_dir/test_direct_a2a.json"
  cleanup_port_forward

  cat > "$run_dir/summary.json" <<JSON
{
  "framework": "$framework",
  "agent_id": "$agent_id",
  "image_name": "$image_name",
  "agent_url": "$agent_url",
  "status": "completed"
}
JSON
}

for fw in langgraph adk openai_agents semantic_kernel; do
  run_framework "$fw"
done

# Build a compact matrix report
{
  echo "| Framework | Agent ID | Build Image | Agent URL | ASL Test Response |"
  echo "|---|---|---|---|---|"
  for fw in langgraph adk openai_agents semantic_kernel; do
    agent_id="$(jq -r '.agent_id' "$OUT_DIR/$fw/summary.json")"
    image_name="$(jq -r '.image_name' "$OUT_DIR/$fw/summary.json")"
    agent_url="$(jq -r '.agent_url' "$OUT_DIR/$fw/summary.json")"
    response_text="$(jq -r '.response_text // ""' "$OUT_DIR/$fw/test_via_asl.json" | tr '\n' ' ' | sed 's/|/\\|/g')"
    echo "| $fw | $agent_id | $image_name | $agent_url | $response_text |"
  done
} > "$OUT_DIR/framework_matrix.md"

echo "Framework experiment run complete. Outputs in: $OUT_DIR"
