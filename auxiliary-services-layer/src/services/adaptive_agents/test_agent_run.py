"""
Standalone test script for calling a deployed A2A agent.

Usage (auto port-forward by Kubernetes service name — recommended):
    python test_agent_run.py --service my-weather-agent-service --prompt "What can you help me with?"
    python test_agent_run.py --service my-weather-agent-service --namespace adaptive-agents --prompt "..."

Usage (direct URL, when a port-forward is already running):
    python test_agent_run.py --url http://localhost:52693 --prompt "What can you help me with?"

List available agent services:
    kubectl get services -n adaptive-agents

Requires:
    pip install a2a-sdk==1.0.3 httpx
"""

from __future__ import annotations

import argparse
import asyncio
import socket
import subprocess
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Generator
from uuid import uuid4

import httpx
from a2a.client import ClientConfig, ClientFactory
from a2a.client.errors import A2AClientError
from a2a.types import (
    AgentCapabilities,
    AgentCard,
    AgentInterface,
    Message,
    Role,
    SendMessageRequest,
    StreamResponse,
    Task,
    TaskArtifactUpdateEvent,
    TaskState,
    TaskStatusUpdateEvent,
)

_ROLE_USER = Role.Value("ROLE_USER")

_ACTIVE_STATES = {
    TaskState.Value("TASK_STATE_SUBMITTED"),
    TaskState.Value("TASK_STATE_WORKING"),
    TaskState.Value("TASK_STATE_INPUT_REQUIRED"),
    TaskState.Value("TASK_STATE_AUTH_REQUIRED"),
}

_DEFAULT_NAMESPACE = "adaptive-agents"
_AGENT_PORT = 8000


# ── Port-forward helpers ───────────────────────────────────────────────────────

def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _wait_for_port(port: int, timeout: int = 20) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=1):
                return True
        except OSError:
            time.sleep(0.5)
    return False


@contextmanager
def _kubectl_port_forward(service: str, namespace: str) -> Generator[str, None, None]:
    """Start kubectl port-forward to a Kubernetes service and yield the local URL."""
    local_port = _find_free_port()
    cmd = [
        "kubectl", "port-forward",
        f"service/{service}",
        f"{local_port}:{_AGENT_PORT}",
        f"--namespace={namespace}",
    ]
    print(f"[port-forward] kubectl port-forward service/{service} {local_port}:{_AGENT_PORT} -n {namespace}")
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        if not _wait_for_port(local_port, timeout=20):
            stderr = proc.stderr.read().decode() if proc.stderr else ""
            proc.kill()
            raise RuntimeError(
                f"kubectl port-forward to '{service}' did not become ready within 20s.\n"
                f"kubectl error: {stderr.strip()}"
            )
        url = f"http://127.0.0.1:{local_port}"
        print(f"[port-forward] ready → {url}\n")
        yield url
    finally:
        proc.kill()
        proc.wait()
        print("\n[port-forward] closed")


# ── A2A client helpers ─────────────────────────────────────────────────────────

@dataclass
class _Session:
    context_id: str | None = None
    task_id: str | None = None
    task_state: int | None = None
    artifact_text: list[str] = field(default_factory=list)
    status_text: list[str] = field(default_factory=list)
    message_text: list[str] = field(default_factory=list)


def _build_agent_card(base_url: str) -> AgentCard:
    return AgentCard(
        supported_interfaces=[
            AgentInterface(protocol_binding="JSONRPC", url=base_url + "/")
        ],
        capabilities=AgentCapabilities(),
        default_input_modes=[],
        default_output_modes=[],
        description="",
        skills=[],
        version="",
        name="",
    )


def _text_from_parts(parts: list) -> str | None:
    texts = [p.text for p in parts if p.WhichOneof("content") == "text" and p.text]
    return "\n".join(texts) if texts else None


def _handle_event(event: StreamResponse, session: _Session) -> str | None:
    which = event.WhichOneof("payload")

    if which == "task":
        task: Task = event.task
        session.task_id = task.id
        if task.status.state:
            session.task_state = task.status.state
        if task.artifacts:
            for artifact in task.artifacts:
                text = _text_from_parts(list(artifact.parts))
                if text:
                    session.artifact_text.append(text)
                    return text
        if task.status.message.parts:
            text = _text_from_parts(list(task.status.message.parts))
            if text:
                session.status_text.append(text)
                return text

    elif which == "status_update":
        update: TaskStatusUpdateEvent = event.status_update
        session.task_id = update.task_id
        session.context_id = update.context_id
        if update.status.state:
            session.task_state = update.status.state
        if update.status.message.parts:
            text = _text_from_parts(list(update.status.message.parts))
            if text:
                session.status_text.append(text)
                return text

    elif which == "artifact_update":
        update: TaskArtifactUpdateEvent = event.artifact_update
        session.task_id = update.task_id
        session.context_id = update.context_id
        if update.artifact.parts:
            text = _text_from_parts(list(update.artifact.parts))
            if text:
                session.artifact_text.append(text)
                return text

    elif which == "message":
        msg: Message = event.message
        if msg.context_id:
            session.context_id = msg.context_id
        if msg.task_id:
            session.task_id = msg.task_id
        text = _text_from_parts(list(msg.parts))
        if text:
            session.message_text.append(text)
            return text

    return None


# ── Main runner ────────────────────────────────────────────────────────────────

async def run(base_url: str, prompt: str) -> None:
    base_url = base_url.rstrip("/")
    session = _Session()

    req = SendMessageRequest()
    req.message.message_id = str(uuid4())
    req.message.role = _ROLE_USER
    req.message.parts.add().text = prompt

    agent_card = _build_agent_card(base_url)
    http_client = httpx.AsyncClient(timeout=300)
    config = ClientConfig(
        streaming=True,
        httpx_client=http_client,
        accepted_output_modes=["text", "text/plain"],
    )
    client = ClientFactory(config).create(agent_card)

    print(f"Sending to: {base_url}")
    print(f"Prompt:     {prompt}\n")
    print("─" * 60)

    last_chunk = None
    try:
        async with http_client:
            async for event in client.send_message(req):
                chunk = _handle_event(event, session)
                if chunk and chunk != last_chunk:
                    print(chunk, flush=True)
                    last_chunk = chunk
    except A2AClientError as e:
        print(f"\n[ERROR] A2A client error: {e}")
        return
    except Exception as e:
        print(f"\n[ERROR] Agent execution failed: {e}")
        print(
            "[HINT] This usually indicates a runtime issue inside the deployed agent "
            "(for example invalid LLM_MODEL/LLM_API_BASE), not a problem in this test script."
        )
        return

    print("─" * 60)

    final = (
        session.artifact_text[-1]
        if session.artifact_text
        else session.status_text[-1]
        if session.status_text
        else session.message_text[-1]
        if session.message_text
        else None
    )

    if final and final != last_chunk:
        print("\n[Final response]")
        print(final)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Test a deployed A2A agent.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "Examples:\n"
            "  # auto port-forward by service name (recommended):\n"
            "  python test_agent_run.py --service my-weather-agent-service --prompt \"Hello\"\n\n"
            "  # direct URL (port-forward already running):\n"
            "  python test_agent_run.py --url http://localhost:52693 --prompt \"Hello\"\n\n"
            "  # list available services:\n"
            "  kubectl get services -n adaptive-agents"
        ),
    )
    parser.add_argument("--prompt", required=True, help="Message to send to the agent")

    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--url", help="Direct agent base URL (e.g. http://localhost:52693)")
    target.add_argument("--service", help="Kubernetes service name (port-forward is set up automatically)")

    parser.add_argument(
        "--namespace",
        default=_DEFAULT_NAMESPACE,
        help=f"Kubernetes namespace for --service (default: {_DEFAULT_NAMESPACE})",
    )

    args = parser.parse_args()

    if args.service:
        with _kubectl_port_forward(args.service, args.namespace) as url:
            asyncio.run(run(url, args.prompt))
    else:
        asyncio.run(run(args.url, args.prompt))


if __name__ == "__main__":
    main()
