#!/usr/bin/env bash
# Verify that an image exists in Amazon ECR.
# Usage: ./verify-image.sh <image_name>
# Exit codes: 0 = found, 1 = not found or error
set -euo pipefail

IMAGE="$1"

# Parse ECR image reference: registry/repo:tag
# Format: 123456789.dkr.ecr.region.amazonaws.com/repo:tag
if [[ ! "$IMAGE" =~ / ]]; then
    echo "ERROR: Invalid image format (missing slash): $IMAGE" >&2
    exit 1
fi

# Extract components
REST="${IMAGE#*/}"  # Everything after first slash
REPO="${REST%%:*}"  # Repo name (before colon)
TAG="${REST##*:}"   # Tag (after colon, defaults to rest if no colon)

# If no tag specified, default to 'latest'
if [[ "$REPO" == "$TAG" ]]; then
    TAG="latest"
fi

# Verify image exists in ECR
if ! aws ecr describe-images \
    --repository-name "$REPO" \
    --image-ids imageTag="$TAG" \
    --query 'imageDetails[0].imageTags' \
    --output json >/dev/null 2>&1; then

    echo "ERROR: Image not found in ECR: $IMAGE (repo=$REPO, tag=$TAG)" >&2
    exit 1
fi

echo "Image verified in ECR: $IMAGE" >&2
exit 0
