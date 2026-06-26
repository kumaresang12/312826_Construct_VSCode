#!/usr/bin/env bash
# Apply a YAML manifest to the Minikube cluster.
# Reads the manifest from stdin so the caller does not need to write a temp file.
set -euo pipefail
kubectl apply -f -
