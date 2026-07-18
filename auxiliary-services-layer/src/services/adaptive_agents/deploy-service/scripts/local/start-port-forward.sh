#!/usr/bin/env bash
# Start a kubectl port-forward and return PID + local port.
# Usage: ./start-port-forward.sh <service_name> <local_port> <remote_port> <namespace>
# Outputs: <local_port> <pid>
set -euo pipefail

SERVICE_NAME="$1"
LOCAL_PORT="$2"
REMOTE_PORT="$3"
NAMESPACE="$4"

# Start port-forward in background
kubectl port-forward \
    "service/${SERVICE_NAME}" \
    "${LOCAL_PORT}:${REMOTE_PORT}" \
    -n "${NAMESPACE}" \
    >/dev/null 2>&1 &

PID=$!

# Verify process started
if ! kill -0 "$PID" 2>/dev/null; then
    echo "ERROR: Failed to start port-forward to service '${SERVICE_NAME}'" >&2
    exit 1
fi

# Output: local_port pid
echo "${LOCAL_PORT} ${PID}"
