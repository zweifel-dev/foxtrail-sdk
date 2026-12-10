"""LangChain / LangGraph (through LangSmith's OpenTelemetry mode).

    pip install foxtrail-agent-trail langchain langchain-anthropic
    export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
    export ANTHROPIC_API_KEY=...
    python langgraph_example.py

start() must run before the first agent run. If you already use LangSmith
(LANGSMITH_TRACING=true and a key), runs keep going there too.
"""

import foxtrail_trail

foxtrail_trail.start(agent="orders-assistant")

from langchain.agents import create_agent  # noqa: E402
from langchain_core.tools import tool  # noqa: E402


@tool
def lookup_order(order_id: str) -> dict:
    """Look up the status of an Acme order."""
    return {"order_id": order_id, "status": "shipped"}


agent = create_agent(
    "anthropic:claude-sonnet-4-5",
    tools=[lookup_order],
    system_prompt="You answer questions about Acme orders.",
    name="orders_agent",
)
result = agent.invoke({"messages": [{"role": "user", "content": "Where is order A-1001?"}]})
print(result["messages"][-1].content)
