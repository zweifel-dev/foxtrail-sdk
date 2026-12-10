"""OpenAI Agents SDK: the OpenInference instrumentation.

Install with the `openai-agents` extra. Runs when the program imports
`agents`. The OpenInference processor is added next to OpenAI's own trace
exporter (`exclusive_processor=False`): runs still reach the OpenAI
dashboard as before. The SDK's switches that turn tracing off are never
used (they would turn off every bridge too).

Skipped when the OpenTelemetry contrib bridge for the same SDK is already
registered, so spans aren't made twice.
"""

from __future__ import annotations

from ..log import debug


def _contrib_registered() -> bool:
    try:
        from agents.tracing import setup

        provider = getattr(setup, "GLOBAL_TRACE_PROVIDER", None)
        multi = getattr(provider, "_multi_processor", None)
        processors = getattr(multi, "_processors", ()) or ()
        return any(
            type(p).__module__.startswith("opentelemetry.instrumentation.openai_agents") for p in processors
        )
    except Exception:
        return False


def instrument(_module=None) -> bool:
    try:
        from openinference.instrumentation.openai_agents import OpenAIAgentsInstrumentor
    except Exception:
        debug("OpenAI Agents: install foxtrail-agent-trail[openai-agents] to send its runs")
        return False
    instrumentor = OpenAIAgentsInstrumentor()
    if instrumentor.is_instrumented_by_opentelemetry:
        return True
    if _contrib_registered():
        debug("OpenAI Agents: the OpenTelemetry contrib bridge is already on; OpenInference not added")
        return False
    instrumentor.instrument(exclusive_processor=False)
    return bool(instrumentor.is_instrumented_by_opentelemetry)
