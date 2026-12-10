"""Strands Agents (also on Bedrock AgentCore).

    pip install foxtrail-agent-trail strands-agents
    export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
    python strands_example.py

Uses Strands' default model (Claude on Amazon Bedrock; AWS credentials needed).
On AgentCore, where ADOT already sends to CloudWatch, Foxtrail is added next to it.
"""

import foxtrail_trail

foxtrail_trail.start(agent="orders-assistant")

from strands import Agent, tool  # noqa: E402


@tool
def lookup_order(order_id: str) -> dict:
    """Look up the status of an Acme order."""
    return {"order_id": order_id, "status": "shipped", "carrier": "Acme Freight"}


agent = Agent(
    name="orders_agent",
    system_prompt="You answer questions about Acme orders.",
    tools=[lookup_order],
)
print(agent("Where is order A-1001?"))
