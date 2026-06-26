#!/usr/bin/env bash
# Retrieve the ALB hostname assigned to the agent's ingress resource.
# Prints the raw hostname to stdout (no trailing newline needed; Python strips it).
# Usage: ./get-url.sh <workload_name> <namespace>
set -euo pipefail

NAME=$1
NAMESPACE=$2

kubectl get ingress "${NAME}-ingress" \
    -n "${NAMESPACE}" \
    -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'
