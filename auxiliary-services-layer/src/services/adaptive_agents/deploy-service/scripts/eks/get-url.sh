#!/usr/bin/env bash
# Return the in-cluster ClusterIP DNS name for the agent service.
# LiteLLM and agents share the same cluster so no external URL is needed.
# Usage: ./get-url.sh <service_name> <namespace> <port>
set -euo pipefail

SERVICE=$1
NAMESPACE=$2
PORT=${3:-8000}
CLUSTER_DOMAIN=${DEPLOY_K8S_CLUSTER_DOMAIN:-cluster.local}

echo "http://${SERVICE}.${NAMESPACE}.svc.${CLUSTER_DOMAIN}:${PORT}"
