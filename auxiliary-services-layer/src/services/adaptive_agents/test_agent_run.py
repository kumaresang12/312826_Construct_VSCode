#!/usr/bin/env python3
"""Simple CLI to test a deployed A2A agent endpoint.

Usage:
  python src/services/adaptive_agents/test_agent_run.py \
    --agent-url http://localhost:28080/ \
    --message "Give me a short supply chain optimization recommendation"
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request


def build_payload(message: str, request_id: str, message_id: str) -> dict:
    return {
        "jsonrpc": "2.0",
        "method": "SendMessage",
        "id": request_id,
        "params": {
            "message": {
                "messageId": message_id,
                "role": "ROLE_USER",
                "parts": [{"text": message}],
            }
        },
    }


def extract_response_text(response_data: dict) -> str:
    result = response_data.get("result", {})
    message = result.get("message") or (
        result.get("task", {}).get("status", {}).get("message")
    )
    if not isinstance(message, dict):
        return "No response text"

    parts = message.get("parts", [])
    if not isinstance(parts, list):
        return "No response text"

    for part in parts:
        if isinstance(part, dict):
            text_val = part.get("text")
            if isinstance(text_val, str) and text_val.strip():
                return text_val

    return "No response text"


def main() -> int:
    parser = argparse.ArgumentParser(description="Test a deployed A2A agent URL")
    parser.add_argument(
        "--agent-url",
        required=True,
        help="Agent base URL, e.g. http://localhost:28080/",
    )
    parser.add_argument(
        "--message",
        required=True,
        help="Message to send to the agent",
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=60,
        help="HTTP timeout in seconds (default: 60)",
    )
    parser.add_argument(
        "--request-id",
        default="test-request-1",
        help="JSON-RPC request id (default: test-request-1)",
    )
    parser.add_argument(
        "--message-id",
        default="test-msg-1",
        help="A2A message id (default: test-msg-1)",
    )
    parser.add_argument(
        "--raw-only",
        action="store_true",
        help="Print only raw JSON response",
    )

    args = parser.parse_args()

    base_url = args.agent_url.rstrip("/") + "/"
    payload = build_payload(
        message=args.message,
        request_id=args.request_id,
        message_id=args.message_id,
    )

    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        base_url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "A2A-Version": "1.0",
        },
    )

    try:
        with urllib.request.urlopen(request, timeout=args.timeout) as response:
            status = response.status
            text = response.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        error_body = exc.read().decode("utf-8", errors="replace")
        print(f"HTTP error: {exc.code}", file=sys.stderr)
        print(error_body, file=sys.stderr)
        return 1
    except urllib.error.URLError as exc:
        print(f"Connection error: {exc.reason}", file=sys.stderr)
        return 1
    except Exception as exc:
        print(f"Unexpected error: {exc}", file=sys.stderr)
        return 1

    try:
        response_data = json.loads(text)
    except json.JSONDecodeError:
        print("Response is not valid JSON", file=sys.stderr)
        print(text)
        return 1

    if args.raw_only:
        print(json.dumps(response_data, indent=2))
        return 0 if 200 <= status < 300 else 1

    response_text = extract_response_text(response_data)

    print(f"Agent URL: {base_url}")
    print(f"HTTP status: {status}")
    print(f"Request message: {args.message}")
    print(f"Response text: {response_text}")
    print("\nRaw response:")
    print(json.dumps(response_data, indent=2))

    return 0 if 200 <= status < 300 else 1


if __name__ == "__main__":
    raise SystemExit(main())
