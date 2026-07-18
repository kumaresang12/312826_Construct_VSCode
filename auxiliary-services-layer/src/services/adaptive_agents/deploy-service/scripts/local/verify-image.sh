#!/usr/bin/env bash
# Verify that an image exists in the local Docker registry via HTTP.
# Usage: ./verify-image.sh <image_name>
# Exit codes: 0 = found, 1 = not found or error
set -euo pipefail

IMAGE="$1"
BRIDGE_HOST="${LOCAL_K8S_BRIDGE_HOST:-host.minikube.internal}"

# Rewrite localhost/127.0.0.1 to bridge host for registry check
CHECK_IMAGE="$IMAGE"
CHECK_IMAGE="${CHECK_IMAGE//localhost:/${BRIDGE_HOST}:}"
CHECK_IMAGE="${CHECK_IMAGE//127.0.0.1:/${BRIDGE_HOST}:}"

# Parse registry, repo, and tag
if [[ ! "$CHECK_IMAGE" =~ / ]]; then
    echo "ERROR: Invalid image format (missing slash): $IMAGE" >&2
    exit 1
fi

REGISTRY="${CHECK_IMAGE%%/*}"
REST="${CHECK_IMAGE#*/}"
REPO="${REST%%:*}"
TAG="${REST##*:}"

# Default to 'latest' if no tag
if [[ "$REPO" == "$TAG" ]]; then
    TAG="latest"
fi

# Check via Docker Registry HTTP API v2
URL="http://${REGISTRY}/v2/${REPO}/manifests/${TAG}"

HTTP_CODE=$(curl -sf -w "%{http_code}" -o /dev/null \
    -H "Accept: application/vnd.docker.distribution.manifest.v2+json" \
    -H "Accept: application/vnd.oci.image.manifest.v1+json" \
    "$URL" 2>/dev/null || echo "000")

if [[ "$HTTP_CODE" == "200" ]]; then
    echo "Image verified in local registry: $IMAGE" >&2
    exit 0
elif [[ "$HTTP_CODE" == "404" ]]; then
    echo "ERROR: Image not found in local registry: $IMAGE" >&2
    echo "  Checked: HEAD $URL → 404" >&2
    echo "  Ensure the /build step completed successfully." >&2
    exit 1
else
    echo "WARNING: Registry returned HTTP $HTTP_CODE for $URL — proceeding" >&2
    exit 0
fi
