#!/usr/bin/env bash
# Verify that the EKS cluster is reachable (in-cluster auth via ServiceAccount).
set -euo pipefail
kubectl cluster-info
