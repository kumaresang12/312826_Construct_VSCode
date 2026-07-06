#!/usr/bin/env python3
"""CLI to test a deployed A2A agent endpoint.

Supports two modes:
- Direct URL mode: pass --agent-url
- Service mode: pass --service and the script will create a temporary
    kubectl port-forward automatically.
"""

from __future__ import annotations

import argparse
import json
import socket
import subprocess
import sys
import time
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
    error = response_data.get("error")
    if isinstance(error, dict):
        error_message = error.get("message")
        if isinstance(error_message, str) and error_message.strip():
            return error_message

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


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _wait_for_port(local_port: int, timeout_seconds: int, proc: subprocess.Popen[str]) -> bool:
    deadline = time.time() + timeout_seconds
    while time.time() < deadline:
        if proc.poll() is not None:
            return False
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(0.25)
            if sock.connect_ex(("127.0.0.1", local_port)) == 0:
                return True
        time.sleep(0.1)
    return False


def _run_request(base_url: str, message: str, timeout: int, request_id: str, message_id: str) -> tuple[int, dict]:
    payload = build_payload(
        message=message,
        request_id=request_id,
        message_id=message_id,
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

    with urllib.request.urlopen(request, timeout=timeout) as response:
        status = response.status
        text = response.read().decode("utf-8")

    return status, json.loads(text)


def main() -> int:
    parser = argparse.ArgumentParser(description="Test a deployed A2A agent URL or Kubernetes service")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument(
        "--agent-url",
        help="Agent base URL, e.g. http://localhost:28080/",
    )
    target.add_argument(
        "--service",
        help="Kubernetes service name, e.g. adk-supply-chain-agent-01-service",
    )
    parser.add_argument(
        "--namespace",
        default="adaptive-agents",
        help="Kubernetes namespace for --service mode (default: adaptive-agents)",
    )
    parser.add_argument(
        "--local-port",
        type=int,
        help="Local port for port-forward in --service mode (default: random free port)",
    )
    parser.add_argument(
        "--port-forward-timeout",
        type=int,
        default=15,
        help="Seconds to wait for port-forward readiness (default: 15)",
    )
    parser.add_argument(
        "--prompt",
        "--message",
        dest="prompt",
        required=True,
        help="Prompt to send to the agent",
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

    pf_proc: subprocess.Popen[str] | None = None
    base_url = args.agent_url.rstrip("/") + "/" if args.agent_url else ""
    try:
        if args.service:
            local_port = args.local_port or _pick_free_port()
            command = [
                "kubectl",
                "port-forward",
                f"service/{args.service}",
                f"{local_port}:8000",
                "-n",
                args.namespace,
            ]
            print(f"[port-forward] {' '.join(command)}")
            pf_proc = subprocess.Popen(
                command,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                text=True,
            )
            ready = _wait_for_port(local_port, args.port_forward_timeout, pf_proc)
            if not ready:
                raise RuntimeError("port-forward did not become ready in time")

            base_url = f"http://127.0.0.1:{local_port}/"
            print(f"[port-forward] ready -> {base_url.rstrip('/')}")

        print(f"\nSending to: {base_url.rstrip('/')}\nPrompt:     {args.prompt}\n")

        status, response_data = _run_request(
            base_url=base_url,
            message=args.prompt,
            timeout=args.timeout,
            request_id=args.request_id,
            message_id=args.message_id,
        )
    except json.JSONDecodeError as exc:
        print(f"Response is not valid JSON: {exc}", file=sys.stderr)
        return 1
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
        if args.raw_only:
            print(json.dumps(response_data, indent=2))
            return 0 if 200 <= status < 300 else 1

        response_text = extract_response_text(response_data)

        print("-" * 60)
        print(response_text)
        print("-" * 60)
        print(f"\nHTTP status: {status}")

        return 0 if 200 <= status < 300 else 1
    finally:
        if pf_proc is not None:
            pf_proc.terminate()
            try:
                pf_proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                pf_proc.kill()
                pf_proc.wait(timeout=3)
            print("\n[port-forward] closed")


if __name__ == "__main__":
    raise SystemExit(main())
