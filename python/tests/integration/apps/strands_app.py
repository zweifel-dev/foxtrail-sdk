"""Strands Agents with a scripted model: one tool call, then an answer; then a failing tool."""
import foxtrail_trail

foxtrail_trail.start(agent="orders-bot", step="triage")

from strands import Agent, tool  # noqa: E402
from strands.models.model import Model  # noqa: E402

PROMPT = "SECRET-PROMPT-7731 where is order A-1001?"
SYSTEM = "SECRET-SYSTEM-9902 you answer order questions."
FAIL = {"on": False}


class ScriptedModel(Model):
    def __init__(self):
        self.config = {"model_id": "scripted-model-1"}

    def update_config(self, **kw):
        self.config.update(kw)

    def get_config(self):
        return self.config

    async def structured_output(self, *a, **kw):
        raise NotImplementedError
        yield

    async def stream(self, messages, tool_specs=None, system_prompt=None, **kwargs):
        has_result = any("toolResult" in c for c in messages[-1].get("content", []))
        yield {"messageStart": {"role": "assistant"}}
        if not has_result:
            yield {"contentBlockStart": {"start": {"toolUse": {"toolUseId": "call_001", "name": "lookup_order"}}}}
            yield {"contentBlockDelta": {"delta": {"toolUse": {"input": '{"order_id": "A-1001"}'}}}}
            yield {"contentBlockStop": {}}
            yield {"messageStop": {"stopReason": "tool_use"}}
        else:
            yield {"contentBlockDelta": {"delta": {"text": "SECRET-ANSWER-5521 shipped."}}}
            yield {"contentBlockStop": {}}
            yield {"messageStop": {"stopReason": "end_turn"}}
        yield {"metadata": {"usage": {"inputTokens": 11, "outputTokens": 7, "totalTokens": 18,
                                      "cacheReadInputTokens": 3, "cacheWriteInputTokens": 2},
                            "metrics": {"latencyMs": 5}}}


@tool
def lookup_order(order_id: str) -> str:
    """Look up an order."""
    if FAIL["on"]:
        raise RuntimeError("SECRET-ERROR-3301 orders service down")
    return f"SECRET-RESULT-4410 {order_id} shipped"


Agent(model=ScriptedModel(), tools=[lookup_order], name="orders_agent", system_prompt=SYSTEM)(PROMPT)
FAIL["on"] = True
Agent(model=ScriptedModel(), tools=[lookup_order], name="orders_agent", system_prompt=SYSTEM)(PROMPT)
