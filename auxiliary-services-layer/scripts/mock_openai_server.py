from __future__ import annotations

import json
import time
from collections.abc import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse


app = FastAPI(title="Mock OpenAI Server")


def _last_user_message(messages: list[dict]) -> str:
    for message in reversed(messages or []):
        if message.get("role") == "user":
            content = message.get("content", "")
            if isinstance(content, str):
                return content
            if isinstance(content, list):
                parts: list[str] = []
                for item in content:
                    if isinstance(item, dict) and item.get("type") == "text":
                        parts.append(str(item.get("text", "")))
                return " ".join(part for part in parts if part).strip()
    return ""


def _mock_text(prompt: str) -> str:
    base = prompt.strip() or "Hello from the mock LLM."
    return f"Mock response: {base}"


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "service": "mock-openai"}


@app.get("/v1/models")
@app.get("/models")
async def models() -> dict[str, list[dict[str, str]]]:
    return {
        "data": [
            {
                "id": "gpt-4o-mini",
                "object": "model",
                "owned_by": "mock",
            }
        ]
    }


async def _stream_chunks(content: str, model: str) -> AsyncIterator[str]:
    created = int(time.time())
    chunk = {
        "id": "chatcmpl-mock",
        "object": "chat.completion.chunk",
        "created": created,
        "model": model,
        "choices": [
            {
                "index": 0,
                "delta": {"role": "assistant", "content": content},
                "finish_reason": None,
            }
        ],
    }
    yield f"data: {json.dumps(chunk)}\n\n"
    final_chunk = {
        "id": "chatcmpl-mock",
        "object": "chat.completion.chunk",
        "created": created,
        "model": model,
        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
    }
    yield f"data: {json.dumps(final_chunk)}\n\n"
    yield "data: [DONE]\n\n"


async def _completion(request: Request) -> Response:
    payload = await request.json()
    model = payload.get("model", "gpt-4o-mini")
    prompt = _last_user_message(payload.get("messages", []))
    content = _mock_text(prompt)

    if payload.get("stream"):
        return StreamingResponse(
            _stream_chunks(content, model),
            media_type="text/event-stream",
        )

    response = {
        "id": "chatcmpl-mock",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": "stop",
            }
        ],
        "usage": {
            "prompt_tokens": 1,
            "completion_tokens": 1,
            "total_tokens": 2,
        },
    }
    return JSONResponse(response)


@app.post("/v1/chat/completions")
@app.post("/chat/completions")
async def chat_completions(request: Request) -> Response:
    return await _completion(request)