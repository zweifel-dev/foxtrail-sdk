"""Google Agent Development Kit (ADK).

    pip install foxtrail-agent-trail google-adk
    export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
    export GOOGLE_API_KEY=...
    python google_adk_example.py
"""

import foxtrail_trail

foxtrail_trail.start(agent="orders-assistant")

import asyncio  # noqa: E402

from google.adk.agents import LlmAgent  # noqa: E402
from google.adk.runners import InMemoryRunner  # noqa: E402
from google.genai import types  # noqa: E402


def lookup_order(order_id: str) -> dict:
    """Look up the status of an Acme order."""
    return {"order_id": order_id, "status": "shipped"}


agent = LlmAgent(
    name="orders_agent",
    model="gemini-2.5-flash",
    instruction="You answer questions about Acme orders.",
    tools=[lookup_order],
)


async def main():
    runner = InMemoryRunner(agent=agent, app_name="orders")
    session = await runner.session_service.create_session(app_name="orders", user_id="support")
    message = types.Content(role="user", parts=[types.Part(text="Where is order A-1001?")])
    async for event in runner.run_async(user_id="support", session_id=session.id, new_message=message):
        if event.is_final_response() and event.content and event.content.parts:
            print(event.content.parts[0].text)


asyncio.run(main())
