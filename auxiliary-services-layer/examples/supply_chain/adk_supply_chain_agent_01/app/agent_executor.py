import asyncio
import logging

import litellm

from a2a.server.agent_execution import AgentExecutor, RequestContext
from a2a.server.events import EventQueue
from a2a.server.tasks import TaskUpdater
from a2a.types import (
    InternalError,
    Part,
    Task,
    TaskStatus,
    TaskState,
    UnsupportedOperationError,
)

from app import agent_config
from app.agent import ADKA2AAgent


logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


class ADKA2AAgentExecutor(AgentExecutor):
    def __init__(self):
        self.agent = ADKA2AAgent()

    async def execute(
        self,
        context: RequestContext,
        event_queue: EventQueue,
    ) -> None:
        if not context.task_id or not context.context_id:
            raise ValueError("RequestContext must have task_id and context_id")

        if not context.message:
            raise ValueError("RequestContext must have a message")

        updater = TaskUpdater(
            event_queue,
            context.task_id,
            context.context_id,
        )

        if not context.current_task:
            await event_queue.enqueue_event(
                Task(
                    id=context.task_id,
                    context_id=context.context_id,
                    status=TaskStatus(
                        state=TaskState.TASK_STATE_SUBMITTED,
                    ),
                )
            )

        await updater.start_work()
        query = context.get_user_input()

        try:
            await asyncio.wait_for(
                self._execute_stream(query, context.context_id, updater),
                timeout=agent_config.REQUEST_TIMEOUT_SECONDS,
            )

        except litellm.AuthenticationError:
            logger.exception("LiteLLM authentication failed")
            parts = [
                Part(
                    text=(
                        "Remote agent authentication failed. Check the "
                        "LiteLLM API configuration for the remote agent."
                    )
                )
            ]
            await updater.failed(updater.new_agent_message(parts))

        except TimeoutError:
            logger.exception("Remote agent request timed out")
            parts = [
                Part(
                    text=(
                        "Remote agent timed out while processing the request."
                    )
                )
            ]
            await updater.failed(updater.new_agent_message(parts))

        except Exception as e:
            logger.exception("Error while executing agent")
            raise InternalError() from e

    async def _execute_stream(
        self,
        query: str,
        context_id: str,
        updater: TaskUpdater,
    ) -> None:
        async for item in self.agent.stream(query, context_id):
            is_task_complete = item["is_task_complete"]
            require_user_input = item["require_user_input"]
            parts = [Part(text=item["content"])]

            if not is_task_complete and not require_user_input:
                await updater.update_status(
                    TaskState.TASK_STATE_WORKING,
                    message=updater.new_agent_message(parts),
                )
            elif require_user_input:
                await updater.requires_input(updater.new_agent_message(parts))
                break
            else:
                await updater.add_artifact(
                    parts,
                    name="agent_result",
                )
                await updater.complete(updater.new_agent_message(parts))
                break

    async def cancel(
        self,
        context: RequestContext,
        event_queue: EventQueue,
    ) -> None:
        raise UnsupportedOperationError()
