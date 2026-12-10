"""Claude Agent SDK query() over a stand-in transport that replays Claude Code frames and
makes a commit in the middle of the session, as an agent would."""
import foxtrail_trail

foxtrail_trail.start(agent="orders-bot")

import asyncio  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import subprocess  # noqa: E402
import sys  # noqa: E402

import anyio  # noqa: E402
import claude_agent_sdk as sdk  # noqa: E402
from claude_agent_sdk._internal.transport import Transport  # noqa: E402

REPO = os.environ["ACME_REPO"]
SID = "11111111-2222-3333-4444-555555555555"
USAGE = {"input_tokens": 11, "output_tokens": 7, "cache_read_input_tokens": 3, "cache_creation_input_tokens": 2}
BEFORE = [
    {"type": "system", "subtype": "init", "session_id": SID, "model": "claude-sonnet-4-5", "cwd": REPO,
     "tools": ["Bash"], "mcp_servers": [], "permissionMode": "default", "apiKeySource": "none",
     "claude_code_version": "2.1.341", "slash_commands": [], "uuid": "u0"},
    {"type": "assistant", "session_id": SID, "uuid": "u1", "parent_tool_use_id": None,
     "message": {"id": "msg_1", "model": "claude-sonnet-4-5", "role": "assistant", "stop_reason": "tool_use",
                 "content": [{"type": "tool_use", "id": "toolu_001", "name": "Bash",
                              "input": {"command": "git commit -am SECRET-PROMPT-7731"}}], "usage": USAGE}},
]
AFTER = [
    {"type": "user", "session_id": SID, "uuid": "u2", "parent_tool_use_id": None,
     "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_001",
                                               "content": "SECRET-RESULT-4410", "is_error": False}]}},
    {"type": "assistant", "session_id": SID, "uuid": "u3", "parent_tool_use_id": None,
     "message": {"id": "msg_2", "model": "claude-sonnet-4-5", "role": "assistant", "stop_reason": "end_turn",
                 "content": [{"type": "text", "text": "SECRET-ANSWER-5521"}], "usage": USAGE}},
    {"type": "result", "subtype": "success", "session_id": SID, "uuid": "u4", "duration_ms": 10,
     "duration_api_ms": 8, "is_error": False, "num_turns": 2, "result": "SECRET-ANSWER-5521",
     "total_cost_usd": 0.0123, "usage": USAGE},
]


def agent_commit():
    with open(os.path.join(REPO, "CHANGELOG.md"), "a") as f:
        f.write("- orders export\n")
    subprocess.run(["git", "add", "CHANGELOG.md"], cwd=REPO, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "changelog"], cwd=REPO, check=True)


class ReplayTransport(Transport):
    def __init__(self):
        self.send, self.recv = anyio.create_memory_object_stream(100)
        self.ready = False

    async def connect(self):
        self.ready = True

    async def write(self, data):
        for line in data.strip().splitlines():
            msg = json.loads(line)
            if msg.get("type") == "control_request":
                await self.send.send({"type": "control_response", "response": {
                    "subtype": "success", "request_id": msg["request_id"], "response": {}}})
            elif msg.get("type") == "user":
                for frame in BEFORE:
                    await self.send.send(frame)
                await self.send.send({"type": "_commit"})
                for frame in AFTER:
                    await self.send.send(frame)

    async def read_messages(self):
        async for frame in self.recv:
            if frame.get("type") == "_commit":
                agent_commit()
                continue
            yield frame
            if frame.get("type") == "result":
                return

    async def close(self):
        self.ready = False

    def is_ready(self):
        return self.ready

    async def end_input(self):
        pass


async def main():
    async for _ in sdk.query(prompt="SECRET-PROMPT-7731 update the changelog", transport=ReplayTransport()):
        pass
    for key in ("CLAUDE_CODE_ENABLE_TELEMETRY", "OTEL_LOGS_EXPORTER", "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
                "OTEL_RESOURCE_ATTRIBUTES"):
        print(f"{key}={os.environ.get(key, '')}")


asyncio.run(asyncio.wait_for(main(), 30))
sys.stdout.flush()
