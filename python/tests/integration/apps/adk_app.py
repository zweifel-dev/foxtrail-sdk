"""Google ADK with a scripted model."""
import foxtrail_trail

foxtrail_trail.start(agent="orders-bot")

import asyncio  # noqa: E402
from typing import AsyncGenerator  # noqa: E402

from google.adk.agents import LlmAgent  # noqa: E402
from google.adk.models.base_llm import BaseLlm  # noqa: E402
from google.adk.models.llm_request import LlmRequest  # noqa: E402
from google.adk.models.llm_response import LlmResponse  # noqa: E402
from google.adk.runners import InMemoryRunner  # noqa: E402
from google.genai import types  # noqa: E402

PROMPT = "SECRET-PROMPT-7731 where is order A-1001?"
SYSTEM = "SECRET-SYSTEM-9902 you answer order questions."
FAIL = {"on": False}


class ScriptedLlm(BaseLlm):
    model: str = "scripted-model-1"

    @classmethod
    def supported_models(cls):
        return ["scripted-.*"]

    async def generate_content_async(self, llm_request: LlmRequest, stream: bool = False
                                     ) -> AsyncGenerator[LlmResponse, None]:
        has_result = any(p.function_response for p in (llm_request.contents[-1].parts or []))
        usage = types.GenerateContentResponseUsageMetadata(prompt_token_count=11, candidates_token_count=7,
                                                           total_token_count=18, cached_content_token_count=3)
        if not has_result:
            content = types.Content(role="model", parts=[types.Part(function_call=types.FunctionCall(
                id="call_001", name="lookup_order", args={"order_id": "A-1001"}))])
        else:
            content = types.Content(role="model", parts=[types.Part(text="SECRET-ANSWER-5521 shipped.")])
        yield LlmResponse(content=content, usage_metadata=usage, finish_reason=types.FinishReason.STOP,
                          model_version="scripted-model-1-001")


def lookup_order(order_id: str) -> str:
    """Look up an order."""
    if FAIL["on"]:
        raise RuntimeError("SECRET-ERROR-3301 orders service down")
    return f"SECRET-RESULT-4410 {order_id} shipped"


agent = LlmAgent(name="orders_agent", model=ScriptedLlm(), instruction=SYSTEM, tools=[lookup_order])


async def ask(runner, session_id):
    session = await runner.session_service.create_session(app_name="orders", user_id="u1", session_id=session_id)
    message = types.Content(role="user", parts=[types.Part(text=PROMPT)])
    async for _ in runner.run_async(user_id="u1", session_id=session.id, new_message=message):
        pass


async def main():
    runner = InMemoryRunner(agent=agent, app_name="orders")
    await ask(runner, "s1")
    FAIL["on"] = True
    try:
        await ask(runner, "s2")
    except Exception:
        pass


asyncio.run(main())
