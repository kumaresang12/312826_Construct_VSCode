#!/usr/bin/env bash
# Rewrite localhost image URLs to be reachable from inside Minikube.
# Usage: ./rewrite-image.sh <image_name>
# Outputs the rewritten image name to stdout
set -euo pipefail

IMAGE="$1"
BRIDGE_HOST="${LOCAL_K8S_BRIDGE_HOST:-host.minikube.internal}"

# Rewrite localhost: → host.minikube.internal:
REWRITTEN="${IMAGE//localhost:/${BRIDGE_HOST}:}"

# Rewrite 127.0.0.1: → host.minikube.internal:
REWRITTEN="${REWRITTEN//127.0.0.1:/${BRIDGE_HOST}:}"

# Log to stderr if rewrite happened
if [[ "$REWRITTEN" != "$IMAGE" ]]; then
    echo "[DEPLOY] Rewrote image ref for Minikube: $IMAGE → $REWRITTEN" >&2
fi

# Output rewritten image to stdout
echo "$REWRITTEN"
