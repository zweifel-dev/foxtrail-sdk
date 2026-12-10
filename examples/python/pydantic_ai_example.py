"""Pydantic AI.

    pip install foxtrail-agent-trail "pydantic-ai-slim[anthropic]"
    export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
    export ANTHROPIC_API_KEY=...
    python pydantic_ai_example.py

The package turns on Pydantic AI's instrumentation (Agent.instrument_all()),
unless you have set it up yourself (for example with Logfire).
"""

import foxtrail_trail

foxtrail_trail.start(agent="orders-assistant")

from pydantic_ai import Agent  # noqa: E402

agent = Agent(
    "anthropic:claude-sonnet-4-5",
    name="orders_agent",
    instructions="You answer questions about Acme orders.",
)


@agent.tool_plain
def lookup_order(order_id: str) -> str:
    """Look up the status of an Acme order."""
    return f"Order {order_id} has shipped."


print(agent.run_sync("Where is order A-1001?").output)
