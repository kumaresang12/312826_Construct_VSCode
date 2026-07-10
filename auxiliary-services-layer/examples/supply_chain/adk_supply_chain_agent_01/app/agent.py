import inspect
import os
from collections.abc import AsyncIterable
from typing import Any, Literal

import litellm
from pydantic import BaseModel, Field

from app import agent_config
from app.tools import TOOLS

litellm.modify_params = True


class ResponseFormat(BaseModel):
    status: Literal["input_required", "completed", "error"] = Field(
        description="A2A status envelope"
    )
    message: str = Field(description="Text response to return to caller")


class ADKA2AAgent:
    AGENT_ID = agent_config.AGENT_ID
    AGENT_DOMAIN = agent_config.AGENT_DOMAIN
    CONFIG_VERSION = agent_config.CONFIG_VERSION
    TEMPLATE_VERSION = agent_config.TEMPLATE_VERSION
    SUPPORTED_CONTENT_TYPES = agent_config.A2A_INPUT_MODES
    SYSTEM_INSTRUCTION = agent_config.SYSTEM_INSTRUCTION
    RUNTIME_INSTRUCTION = agent_config.RUNTIME_INSTRUCTION

    def __init__(self):
        self._model_name = os.environ.get("LLM_MODEL", agent_config.MODEL_NAME)
        self._api_base = os.environ.get("LLM_API_BASE") or None
        self._api_key = os.environ.get("LLM_API_KEY")
        self._history: dict[str, list[dict[str, str]]] = {}

    def _get_history(self, context_id: str) -> list[dict[str, str]]:
        if context_id not in self._history:
            self._history[context_id] = [
                {"role": "system", "content": self.RUNTIME_INSTRUCTION}
            ]
        return self._history[context_id]

    def _classify(self, text: str) -> ResponseFormat:
        lower = text.lower()
        if not text.strip():
            return ResponseFormat(status="error", message="Agent returned an empty response.")
        if any(phrase in lower for phrase in (
            "could you please",
            "please provide",
            "please share",
            "could you share",
            "i need",
            "what is your",
            "could you clarify",
            "could you tell me",
        )):
            return ResponseFormat(status="input_required", message=text)
        return ResponseFormat(status="completed", message=text)

    def _to_a2a(self, rf: ResponseFormat) -> dict[str, Any]:
        if rf.status == "input_required":
            return {"is_task_complete": False, "require_user_input": True, "content": rf.message}
        if rf.status == "completed":
            return {"is_task_complete": True, "require_user_input": False, "content": rf.message}
        return {"is_task_complete": False, "require_user_input": True, "content": rf.message}

    async def _run_with_adk(self, query: str, history: list[dict[str, str]]) -> str | None:
        try:
            from google.adk import Agent as ADKAgent  # type: ignore
            from google.adk.runners import Runner as ADKRunner  # type: ignore
        except Exception:
            return None

        try:
            model: Any = self._model_name
            if not self._model_name.startswith("gemini"):
                from google.adk.models.lite_llm import LiteLlm  # type: ignore

                model = LiteLlm(
                    model=self._model_name,
                    api_base=self._api_base,
                    api_key=self._api_key,
                )

            adk_agent = ADKAgent(
                name=agent_config.AGENT_NAME,
                instruction=self.RUNTIME_INSTRUCTION,
                model=model,
                tools=TOOLS,
            )
            runner = ADKRunner(agent=adk_agent)
            result = runner.run(query)
            if inspect.isawaitable(result):
                result = await result
            if isinstance(result, str):
                return result
            if hasattr(result, "final_output"):
                return str(result.final_output)
            return str(result)
        except Exception:
            return None

    async def _run_with_litellm(self, history: list[dict[str, str]]) -> str:
        response = await litellm.acompletion(
            model=self._model_name,
            api_base=self._api_base,
            api_key=self._api_key,
            messages=history,
            temperature=agent_config.MODEL_TEMPERATURE,
            timeout=agent_config.LLM_TIMEOUT_SECONDS,
            max_tokens=12000,
        )
        content = response["choices"][0]["message"]["content"]
        return content if isinstance(content, str) else str(content)

    async def stream(self, query: str, context_id: str) -> AsyncIterable[dict[str, Any]]:
        history = self._get_history(context_id)
        history.append({"role": "user", "content": query})

        yield {
            "is_task_complete": False,
            "require_user_input": False,
            "content": "Processing...",
        }

        text = await self._run_with_adk(query, history)
        if text is None:
            text = await self._run_with_litellm(history)

        history.append({"role": "assistant", "content": text})
        yield self._to_a2a(self._classify(text))
