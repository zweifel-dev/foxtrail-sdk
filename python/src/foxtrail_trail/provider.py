"""Where Foxtrail's span processor goes.

- No tracer provider set yet: install an SDK `TracerProvider` with
  Foxtrail's processor as the global one.
- An SDK `TracerProvider` is already set (ADOT on AgentCore, LangSmith's,
  a team's Datadog, New Relic or Honeycomb OpenTelemetry setup): add
  Foxtrail's processor to it. Its other processors, exporters and
  resource are not touched.
- Anything else (a no-op provider set on purpose, a vendor's own
  provider): leave it, say so in debug output, and let the team add
  `foxtrail_trail.span_processor()` themselves.

The provider the package installs gives way: when the program later sets
its own provider with `trace.set_tracer_provider` (its Datadog or New
Relic setup running after `start()`, or after `foxtrail-trail run`), that
provider becomes the global one, as it would have without the package,
and Foxtrail's processor joins it.
"""

from __future__ import annotations

from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider

from .log import debug

OWN = "own"
ATTACHED = "attached"
MANUAL = "manual"


def _has(provider, processor) -> bool:
    multi = getattr(provider, "_active_span_processor", None)
    return any(p is processor for p in getattr(multi, "_span_processors", ()) or ())


def _add(provider: TracerProvider, processor) -> None:
    if not _has(provider, processor):
        provider.add_span_processor(processor)


_own = None
_original_set = None


def _give_way(processor) -> None:
    """Let a later `set_tracer_provider` replace the provider we installed."""
    global _original_set
    if _original_set is not None:
        return
    original = trace.set_tracer_provider

    def set_tracer_provider(tracer_provider):
        global _own
        own = _own
        if own is not None and tracer_provider is not own and trace.get_tracer_provider() is own:
            try:
                from opentelemetry.util._once import Once

                trace._TRACER_PROVIDER = None
                trace._TRACER_PROVIDER_SET_ONCE = Once()
            except Exception as exc:  # internals moved: behave as without the package
                debug("could not hand over the tracer provider: %s", exc)
                return original(tracer_provider)
            _own = None
            original(tracer_provider)
            if isinstance(tracer_provider, TracerProvider):
                try:
                    _add(tracer_provider, processor)
                    debug("the program set its own tracer provider; Foxtrail joined it")
                except Exception as exc:
                    debug("could not join the program's tracer provider: %s", exc)
            return None
        return original(tracer_provider)

    set_tracer_provider.__doc__ = original.__doc__
    _original_set = original
    trace.set_tracer_provider = set_tracer_provider


def attach(processor, resources) -> str:
    global _own
    current = trace.get_tracer_provider()
    if isinstance(current, TracerProvider):
        _add(current, processor)
        debug("joined the tracer provider already set up (%s)", type(current).__name__)
        return ATTACHED
    if isinstance(current, trace.ProxyTracerProvider):
        provider = TracerProvider(resource=resources.provider_resource())
        provider.add_span_processor(processor)
        trace.set_tracer_provider(provider)
        now = trace.get_tracer_provider()
        if now is provider:
            _own = provider
            _give_way(processor)
            debug("installed a tracer provider")
            return OWN
        if isinstance(now, TracerProvider):
            _add(now, processor)
            return ATTACHED
        current = now
    debug(
        "the global tracer provider is %s, not an OpenTelemetry SDK provider; add "
        "foxtrail_trail.span_processor() to your provider to send agent runs",
        type(current).__name__,
    )
    return MANUAL
