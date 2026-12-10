"""OpenAI Agents SDK with its real OpenAI client over a mocked HTTP transport (no network)."""
import foxtrail_trail

foxtrail_trail.start(agent="orders-bot")

import asyncio  # noqa: E402
import json  # noqa: E402

import httpx2 as httpx  # noqa: E402
from agents import Agent, RunConfig, Runner, function_tool  # noqa: E402
from agents.models.openai_responses import OpenAIResponsesModel  # noqa: E402
from openai import AsyncOpenAI  # noqa: E402

PROMPT = "SECRET-PROMPT-7731 where is order A-1001?"
SYSTEM = "SECRET-SYSTEM-9902 you answer order questions."
FAIL = {"on": False}
USAGE = {"input_tokens": 11, "output_tokens": 7, "total_tokens": 18,
         "input_tokens_details": {"cached_tokens": 3}, "output_tokens_details": {"reasoning_tokens": 1}}


def handler(request):
    body = json.loads(request.content)
    items = body["input"]
    last = items[-1] if isinstance(items, list) else {}
    if isinstance(last, dict) and last.get("type") == "function_call_output":
        out = [{"type": "message", "id": "msg_1", "role": "assistant", "status": "completed",
                "content": [{"type": "output_text", "text": "SECRET-ANSWER-5521 shipped.", "annotations": []}]}]
    else:
        out = [{"type": "function_call", "id": "fc_1", "call_id": "call_001", "name": "lookup_order",
                "arguments": '{"order_id": "A-1001"}', "status": "completed"}]
    return httpx.Response(200, json={"id": "resp_123", "object": "response", "created_at": 0,
                                     "model": "gpt-4o-mini-2024-07-18", "status": "completed", "output": out,
                                     "parallel_tool_calls": True, "tool_choice": "auto", "tools": [],
                                     "usage": USAGE})


client = AsyncOpenAI(api_key="sk-test", base_url="https://api.example.com/v1",
                     http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))


@function_tool
def lookup_order(order_id: str) -> str:
    """Look up an order."""
    if FAIL["on"]:
        raise RuntimeError("SECRET-ERROR-3301 orders service down")
    return f"SECRET-RESULT-4410 {order_id} shipped"


agent = Agent(name="orders_agent", instructions=SYSTEM, model=OpenAIResponsesModel("gpt-4o-mini", client),
              tools=[lookup_order])


async def main():
    config = RunConfig(workflow_name="orders_workflow", group_id="conv-1")
    await Runner.run(agent, PROMPT, run_config=config)
    FAIL["on"] = True
    try:
        await Runner.run(agent, PROMPT, run_config=config)
    except Exception:
        pass


asyncio.run(main())
