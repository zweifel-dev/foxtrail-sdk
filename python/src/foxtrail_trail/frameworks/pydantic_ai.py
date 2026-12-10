"""Pydantic AI: `Agent.instrument_all()`, when the program imports it.

Left alone when instrumentation is already set up (for example by
Logfire), so the team's own settings stay. Content the instrumentation
records is dropped by the allowlist before export.
"""

from __future__ import annotations

from ..log import debug


def instrument(module=None) -> bool:
    try:
        from pydantic_ai import Agent
    except Exception:
        return False
    current = getattr(Agent, "_instrument_default", False)
    if current is not False:
        debug("Pydantic AI: instrumentation already set up; left as is")
        return True
    Agent.instrument_all()
    return True
