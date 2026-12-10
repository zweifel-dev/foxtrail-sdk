"""Framework switches, run by `start()`.

| Framework                          | What the package does                              |
|------------------------------------|----------------------------------------------------|
| Strands, Google ADK, Microsoft     | nothing: they use the global tracer provider       |
| Agent Framework                    |                                                    |
| LangChain, LangGraph (LangSmith)   | LangSmith's OpenTelemetry mode (langsmith.py)      |
| OpenAI Agents SDK                  | OpenInference instrumentation (openai_agents.py)   |
| Pydantic AI                        | `Agent.instrument_all()` (pydantic_ai.py)          |
| Claude Agent SDK                   | CLI environment and commit records (claude.py)     |

Nothing is imported here that the program doesn't import itself: the
OpenAI Agents and Pydantic AI switches run when the program imports them.
"""

from __future__ import annotations

from .. import hooks
from ..log import debug
from . import claude, langsmith, openai_agents, pydantic_ai


def switch_on(trail) -> None:
    for name, step in (
        ("LangSmith", _langsmith),
        ("OpenAI Agents", _openai_agents),
        ("Pydantic AI", _pydantic_ai),
        ("Claude Agent SDK", claude.setup),
    ):
        try:
            step(trail)
        except Exception as exc:
            debug("%s switch skipped: %s: %s", name, type(exc).__name__, exc)


def _langsmith(trail) -> None:
    if hooks.installed("langsmith"):
        langsmith.configure()


def _openai_agents(trail) -> None:
    if hooks.installed("agents") and hooks.installed("openinference"):
        hooks.when_imported("agents", openai_agents.instrument)


def _pydantic_ai(trail) -> None:
    if hooks.installed("pydantic_ai"):
        hooks.when_imported("pydantic_ai", pydantic_ai.instrument)
