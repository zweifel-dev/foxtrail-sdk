"""Microsoft Agent Framework with a scripted chat client."""
import foxtrail_trail

foxtrail_trail.start(agent="orders-bot")

import asyncio  # noqa: E402

from agent_framework import (Agent, BaseChatClient, ChatMiddlewareLayer, ChatResponse, Content,  # noqa: E402
                             FunctionInvocationLayer, Message, tool)
from agent_framework.observability import ChatTelemetryLayer  # noqa: E402

PROMPT = "SECRET-PROMPT-7731 where is order A-1001?"
SYSTEM = "SECRET-SYSTEM-9902 you answer order questions."
FAIL = {"on": False}


class ScriptedRaw(BaseChatClient):
    OTEL_PROVIDER_NAME = "scripted"

    async def _get(self, messages):
        has_result = any(c.type == "function_result" for c in messages[-1].contents)
        usage = {"input_token_count": 11, "output_token_count": 7, "total_token_count": 18,
                 "cache_read_input_token_count": 3, "cache_creation_input_token_count": 2}
        if not has_result:
            msg = Message(role="assistant", contents=[Content.from_function_call(
                call_id="call_001", name="lookup_order", arguments='{"order_id": "A-1001"}')])
        else:
            msg = Message(role="assistant", contents=["SECRET-ANSWER-5521 shipped."])
        return ChatResponse(messages=[msg], response_id="resp_123", model="scripted-model-1", usage_details=usage)

    def _inner_get_response(self, *, messages, stream, options, **kwargs):
        if stream:
            raise NotImplementedError
        return self._get(messages)


class ScriptedClient(FunctionInvocationLayer, ChatMiddlewareLayer, ChatTelemetryLayer, ScriptedRaw):
    pass


@tool
def lookup_order(order_id: str) -> str:
    """Look up an order."""
    if FAIL["on"]:
        raise RuntimeError("SECRET-ERROR-3301 orders service down")
    return f"SECRET-RESULT-4410 {order_id} shipped"


async def main():
    agent = Agent(client=ScriptedClient(), name="orders_agent", instructions=SYSTEM, tools=[lookup_order],
                  default_options={"model": "scripted-model-1"})
    session = agent.create_session()
    await agent.run(PROMPT, session=session)
    FAIL["on"] = True
    try:
        await agent.run(PROMPT, session=session)
    except Exception:
        pass


asyncio.run(main())
