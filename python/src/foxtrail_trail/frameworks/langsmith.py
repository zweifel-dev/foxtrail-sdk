"""LangChain and LangGraph: LangSmith's OpenTelemetry mode.

- LangSmith not configured (no tracing variables): switch on OpenTelemetry
  only (`LANGSMITH_TRACING`, `LANGSMITH_OTEL_ENABLED`, `LANGSMITH_OTEL_ONLY`),
  so spans go to the tracer provider and nothing goes to LangSmith.
- LangSmith tracing already on: add only `LANGSMITH_OTEL_ENABLED`, so runs
  keep going to LangSmith and also reach Foxtrail.
- Tracing switched off on purpose, or a tracing mode chosen: leave it.

Only when `langsmith` is installed. LangSmith reads these when it first
traces a run, so `start()` belongs at the top of the program.
"""

from __future__ import annotations

import os
import sys
from typing import List, MutableMapping, Optional

from ..log import debug
from ..settings import truthy

TRACING = ("LANGSMITH_TRACING", "LANGCHAIN_TRACING_V2", "LANGCHAIN_TRACING")
KEYS = ("LANGSMITH_API_KEY", "LANGCHAIN_API_KEY")
MODE = ("LANGSMITH_TRACING_MODE", "LANGSMITH_OTEL_ENABLED", "LANGSMITH_OTEL_ONLY")


def configure(environ: Optional[MutableMapping[str, str]] = None) -> List[str]:
    """Set LangSmith's variables as described above. Returns the names set."""
    env = os.environ if environ is None else environ
    if any((env.get(k) or "").strip() for k in MODE):
        debug("LangSmith: tracing mode already chosen; left as is")
        return []
    tracing = [k for k in TRACING if (env.get(k) or "").strip()]
    if tracing and not any(truthy(env.get(k)) for k in tracing):
        debug("LangSmith: tracing switched off by %s; left as is", tracing[0])
        return []
    if tracing:
        env["LANGSMITH_OTEL_ENABLED"] = "true"
        changed = ["LANGSMITH_OTEL_ENABLED"]
        if not any((env.get(k) or "").strip() for k in KEYS):
            debug("LangSmith: tracing is on but no API key is set")
    else:
        changed = []
        for key in ("LANGSMITH_TRACING", "LANGSMITH_OTEL_ENABLED", "LANGSMITH_OTEL_ONLY"):
            env[key] = "true"
            changed.append(key)
    _clear_cache()
    return changed


def _clear_cache() -> None:
    """LangSmith caches environment reads; clear them if it's loaded."""
    utils = sys.modules.get("langsmith.utils")
    for name in ("get_env_var", "get_tracer_project"):
        try:
            getattr(utils, name).cache_clear()
        except Exception:
            pass
