#!/usr/bin/env bash
# Verify that the local Minikube cluster is reachable.
set -euo pipefail
kubectl cluster-info
