"""Claude Agent SDK.

    pip install foxtrail-agent-trail claude-agent-sdk
    export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
    export ANTHROPIC_API_KEY=...
    cd /path/to/your/repository
    python claude_agent_sdk_example.py

The package switches on Claude Code's telemetry for the session, and
reports the commits the session makes.
"""

import foxtrail_trail

foxtrail_trail.start(agent="changelog-writer", step="docs")

import anyio  # noqa: E402
from claude_agent_sdk import ClaudeAgentOptions, ResultMessage, query  # noqa: E402


async def main():
    options = ClaudeAgentOptions(
        allowed_tools=["Read", "Edit", "Bash(git add:*)", "Bash(git commit:*)"],
        permission_mode="acceptEdits",
    )
    prompt = "Add a CHANGELOG.md entry for the new orders export, then commit it."
    async for message in query(prompt=prompt, options=options):
        if isinstance(message, ResultMessage):
            print(message.result)


anyio.run(main)
