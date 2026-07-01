#!/usr/bin/env bash
set -euo pipefail

OUT_DIR="${OUT_DIR:-/tmp/asl-framework-experiments-manual-$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$OUT_DIR"

agentcore_log="$OUT_DIR/agentcore_attempt.md"
azure_log="$OUT_DIR/azure_attempt.md"

{
  echo "# AgentCore Attempt"
  echo
  echo "- Date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if command -v agentcore >/dev/null 2>&1; then
    echo "- CLI: present"
    echo "- Command attempted: agentcore --help"
    if agentcore --help > "$OUT_DIR/agentcore_help.txt" 2>&1; then
      echo "- Result: CLI reachable. See agentcore_help.txt"
      echo "- Next step: wire container image publication and service registration flow for one framework agent."
    else
      echo "- Result: CLI present but command failed."
      echo "- Failure:"
      echo '```'
      cat "$OUT_DIR/agentcore_help.txt"
      echo '```'
    fi
  else
    echo "- CLI: not found"
    echo "- Result: blocked at local prerequisite (AgentCore CLI unavailable)."
    echo "- Friction point: no local tooling for publish/register/deploy workflow validation."
  fi
} > "$agentcore_log"

{
  echo "# Azure Attempt"
  echo
  echo "- Date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if command -v az >/dev/null 2>&1; then
    echo "- CLI: present"
    echo "- Command attempted: az account show"
    if az account show > "$OUT_DIR/az_account.json" 2> "$OUT_DIR/az_account.err"; then
      sub_id="$(jq -r '.id // empty' "$OUT_DIR/az_account.json" 2>/dev/null || true)"
      echo "- Result: authenticated"
      echo "- Subscription: ${sub_id:-unknown}"
      echo "- Next step: provision ACR/AKS and run framework deployment parity checks."
    else
      echo "- Result: authentication missing or failed"
      echo "- Failure:"
      echo '```'
      cat "$OUT_DIR/az_account.err"
      echo '```'
      echo "- Friction point: Azure access/auth not available from current shell context."
    fi
  else
    echo "- CLI: not found"
    echo "- Result: blocked at local prerequisite (Azure CLI unavailable)."
    echo "- Friction point: cannot validate AKS/ACI deployment path from this machine/session."
  fi
} > "$azure_log"

echo "Attempt logs written to: $OUT_DIR"
