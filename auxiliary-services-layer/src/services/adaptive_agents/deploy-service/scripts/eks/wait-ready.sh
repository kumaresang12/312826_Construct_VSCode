#!/usr/bin/env bash
# Poll until the named deployment's pods are ready on EKS.
# Usage: ./wait-ready.sh <name> <namespace> <timeout_seconds>
set -euo pipefail

NAME=$1
NAMESPACE=$2
TIMEOUT=${3:-120}

kubectl wait --for=condition=ready pod \
    --selector="app=${NAME}" \
    --namespace="${NAMESPACE}" \
    --timeout="${TIMEOUT}s"
