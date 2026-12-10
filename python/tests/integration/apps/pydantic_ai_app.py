"""Pydantic AI with a function model."""
import foxtrail_trail

foxtrail_trail.start(agent="orders-bot")

from pydantic_ai import Agent  # noqa: E402
from pydantic_ai.messages import ModelResponse, RetryPromptPart, TextPart, ToolCallPart, ToolReturnPart  # noqa: E402
from pydantic_ai.models.function import AgentInfo, FunctionModel  # noqa: E402
from pydantic_ai.usage import RequestUsage  # noqa: E402

PROMPT = "SECRET-PROMPT-7731 where is order A-1001?"
SYSTEM = "SECRET-SYSTEM-9902 you answer order questions."
FAIL = {"on": False}


def scripted(messages, info: AgentInfo) -> ModelResponse:
    has_result = any(isinstance(p, (ToolReturnPart, RetryPromptPart)) for p in messages[-1].parts)
    usage = RequestUsage(input_tokens=11, output_tokens=7, cache_read_tokens=3, cache_write_tokens=2)
    if not has_result:
        return ModelResponse(parts=[ToolCallPart("lookup_order", {"order_id": "A-1001"}, tool_call_id="call_001")],
                             usage=usage, model_name="scripted-model-1")
    return ModelResponse(parts=[TextPart("SECRET-ANSWER-5521 shipped.")], usage=usage, model_name="scripted-model-1")


agent = Agent(FunctionModel(scripted, model_name="scripted-model-1"), name="orders_agent", instructions=SYSTEM)


@agent.tool_plain
def lookup_order(order_id: str) -> str:
    """Look up an order."""
    if FAIL["on"]:
        raise RuntimeError("SECRET-ERROR-3301 orders service down")
    return f"SECRET-RESULT-4410 {order_id} shipped"


agent.run_sync(PROMPT)
FAIL["on"] = True
try:
    agent.run_sync(PROMPT)
except Exception:
    pass
