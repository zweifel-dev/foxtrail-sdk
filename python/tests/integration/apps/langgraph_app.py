"""LangChain create_agent (LangGraph) with a scripted chat model; LangSmith not configured."""
import foxtrail_trail

foxtrail_trail.start(agent="orders-bot")

from typing import Any, List, Optional  # noqa: E402

from langchain.agents import create_agent  # noqa: E402
from langchain_core.language_models.chat_models import BaseChatModel  # noqa: E402
from langchain_core.messages import AIMessage, BaseMessage, ToolMessage  # noqa: E402
from langchain_core.outputs import ChatGeneration, ChatResult  # noqa: E402
from langchain_core.tools import tool  # noqa: E402

PROMPT = "SECRET-PROMPT-7731 where is order A-1001?"
SYSTEM = "SECRET-SYSTEM-9902 you answer order questions."
FAIL = {"on": False}
USAGE = {"input_tokens": 11, "output_tokens": 7, "total_tokens": 18,
         "input_token_details": {"cache_read": 3, "cache_creation": 2}}


class ScriptedChat(BaseChatModel):
    model_name: str = "scripted-model-1"

    @property
    def _llm_type(self) -> str:
        return "scripted"

    @property
    def _identifying_params(self):
        return {"model_name": self.model_name}

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages: List[BaseMessage], stop: Optional[List[str]] = None, run_manager=None,
                  **kwargs: Any) -> ChatResult:
        if isinstance(messages[-1], ToolMessage):
            msg = AIMessage(content="SECRET-ANSWER-5521 shipped.", usage_metadata=USAGE)
        else:
            msg = AIMessage(content="", tool_calls=[{"name": "lookup_order", "args": {"order_id": "A-1001"},
                                                     "id": "call_001", "type": "tool_call"}], usage_metadata=USAGE)
        return ChatResult(generations=[ChatGeneration(message=msg)],
                          llm_output={"model_name": self.model_name})


@tool
def lookup_order(order_id: str) -> str:
    """Look up an order."""
    if FAIL["on"]:
        raise RuntimeError("SECRET-ERROR-3301 orders service down")
    return f"SECRET-RESULT-4410 {order_id} shipped"


agent = create_agent(ScriptedChat(), [lookup_order], system_prompt=SYSTEM, name="orders_agent")
agent.invoke({"messages": [{"role": "user", "content": PROMPT}]})
FAIL["on"] = True
try:
    agent.invoke({"messages": [{"role": "user", "content": PROMPT}]})
except Exception:
    pass
