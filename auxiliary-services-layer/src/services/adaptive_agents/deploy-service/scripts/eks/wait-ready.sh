#!/usr/bin/env bash
# Poll until the named deployment's pods are ready on EKS.
# Usage: ./wait-ready.sh <name> <namespace> <timeout_seconds>
set -euo pipefail

NAME=$1
NAMESPACE=$2
TIMEOUT=${3:-120}

# Original: kubectl wait --for=condition=ready pod fails on Fargate if no pods
# exist yet (scheduling takes 60-90s) — it times out immediately with nothing to wait on.
# kubectl rollout status handles the pre-pod phase correctly.
# kubectl wait --for=condition=ready pod \
#     --selector="app=${NAME}" \
#     --namespace="${NAMESPACE}" \
#     --timeout="${TIMEOUT}s"

kubectl rollout status deployment/"${NAME}" \
    --namespace="${NAMESPACE}" \
    --timeout="${TIMEOUT}s"
