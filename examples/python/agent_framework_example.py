"""Microsoft Agent Framework.

    pip install foxtrail-sdk agent-framework-core agent-framework-openai
    export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
    export OPENAI_API_KEY=...
    python agent_framework_example.py

The framework's instrumentation is on by default (ENABLE_INSTRUMENTATION).
"""

import foxtrail_sdk

foxtrail_sdk.start(agent="orders-assistant")

import asyncio  # noqa: E402

from agent_framework import Agent, tool  # noqa: E402
from agent_framework.openai import OpenAIChatClient  # noqa: E402


@tool
def lookup_order(order_id: str) -> str:
    """Look up the status of an Acme order."""
    return f"Order {order_id} has shipped."


async def main():
    agent = Agent(
        client=OpenAIChatClient("gpt-4.1-mini"),
        name="orders_agent",
        instructions="You answer questions about Acme orders.",
        tools=[lookup_order],
    )
    result = await agent.run("Where is order A-1001?")
    print(result.text)


asyncio.run(main())
