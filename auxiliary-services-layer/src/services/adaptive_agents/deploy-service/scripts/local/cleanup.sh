#!/usr/bin/env bash
# Kill a port-forward process by PID.
# Usage: ./cleanup.sh <pid>
set -euo pipefail

PID="$1"

if kill -0 "$PID" 2>/dev/null; then
    kill "$PID" 2>/dev/null || true
    echo "Killed port-forward process: $PID" >&2
fi
