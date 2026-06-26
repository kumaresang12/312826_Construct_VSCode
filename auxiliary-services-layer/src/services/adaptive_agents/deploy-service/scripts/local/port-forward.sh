#!/usr/bin/env bash
# Open a persistent port-forward from the host to a Kubernetes service.
# The process stays alive until killed by the caller (MinikubeBackend manages its lifecycle).
# Usage: ./port-forward.sh <service_name> <local_port> <remote_port> <namespace>
set -euo pipefail

SERVICE=$1
LOCAL_PORT=$2
REMOTE_PORT=$3
NAMESPACE=$4

kubectl port-forward "service/${SERVICE}" "${LOCAL_PORT}:${REMOTE_PORT}" \
    --namespace="${NAMESPACE}"
