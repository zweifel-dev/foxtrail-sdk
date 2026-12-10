"""OpenAI Agents SDK.

    pip install "foxtrail-agent-trail[openai-agents]" openai-agents
    export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
    export OPENAI_API_KEY=...
    python openai_agents_example.py

The extra installs the OpenInference bridge. Traces still reach the OpenAI
dashboard as before.
"""

import foxtrail_trail

foxtrail_trail.start(agent="orders-assistant")

from agents import Agent, Runner, function_tool  # noqa: E402


@function_tool
def lookup_order(order_id: str) -> str:
    """Look up the status of an Acme order."""
    return f"Order {order_id} has shipped."


agent = Agent(
    name="orders_agent",
    instructions="You answer questions about Acme orders.",
    tools=[lookup_order],
)
result = Runner.run_sync(agent, "Where is order A-1001?")
print(result.final_output)
