"""`FoxtrailSpanProcessor`: Foxtrail's copy of each agent span.

`on_end` builds a new `ReadableSpan` with only what the allowlist names
(see allowlist.py) and hands it to the package's own batch processor. The
original span, and every other processor and exporter on the provider,
are untouched.

The copy has: name (fixed for OpenInference and LangSmith), kind, trace, span and parent
ids, start and end, the status code (never its description), no events,
no links, the allowlisted attributes (text cut to 200 characters), the
head commit and branch read when the span ended, `error.type` from the
exception's class name when the span failed without one, and LangSmith's
cache token counts. The resource is merged as resource.py says.

Nothing here may raise into the framework that ended the span.
"""

from __future__ import annotations

import json
import re
import threading
from typing import Callable, Optional

from opentelemetry.context import Context
from opentelemetry.sdk.trace import ReadableSpan, Span, SpanProcessor
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.sdk.util.instrumentation import InstrumentationScope
from opentelemetry.trace import Status, StatusCode

from .allowlist import LANGSMITH_USAGE, filter_attributes, is_agent_span, text
from .log import debug
from .resource import Resources
from .vcs import Refs

_CLASS_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$")
SCHEDULE_DELAY_MS = 5000


def error_type_from_events(span: ReadableSpan) -> Optional[str]:
    """The class name of the span's recorded exception (never its message)."""
    for event in span.events or ():
        if event.name != "exception":
            continue
        raw = (event.attributes or {}).get("exception.type")
        if isinstance(raw, str):
            raw = raw.strip()
            if _CLASS_NAME.match(raw):
                return text(raw.rsplit(".", 1)[-1])
    return None


def langsmith_cache_tokens(raw: object) -> dict:
    """Cache token counts from LangSmith's `usage_metadata` JSON."""
    out = {}
    try:
        usage = json.loads(raw) if isinstance(raw, str) else raw
        details = usage.get("input_token_details") or {}
        read, made = details.get("cache_read"), details.get("cache_creation")
        if isinstance(read, (int, float)) and not isinstance(read, bool):
            out["gen_ai.usage.cache_read.input_tokens"] = int(read)
        if isinstance(made, (int, float)) and not isinstance(made, bool):
            out["gen_ai.usage.cache_creation.input_tokens"] = int(made)
    except Exception:
        pass
    return out


class FoxtrailSpanProcessor(SpanProcessor):
    """Copies agent spans, cleaned, to Foxtrail's own batch processor.

    Add it to a `TracerProvider` the team builds when the package cannot
    do it for them: `provider.add_span_processor(foxtrail_sdk.span_processor())`.
    """

    def __init__(
        self,
        exporter,
        resources: Resources,
        refs: Callable[[], Refs],
        schedule_delay_millis: int = SCHEDULE_DELAY_MS,
    ):
        self.resources = resources
        self._refs = refs
        self.batch = BatchSpanProcessor(exporter, schedule_delay_millis=schedule_delay_millis)
        self._closed = False
        self._lock = threading.Lock()

    def on_start(self, span: Span, parent_context: Optional[Context] = None) -> None:
        return None

    def copy(self, span: ReadableSpan) -> Optional[ReadableSpan]:
        """Foxtrail's copy of `span`, or None when it is not an agent span."""
        source = span.attributes or {}
        if not is_agent_span(source):
            return None
        attributes = filter_attributes(source)
        status = span.status.status_code if span.status is not None else StatusCode.UNSET
        if status == StatusCode.ERROR and "error.type" not in attributes:
            found = error_type_from_events(span)
            if found:
                attributes["error.type"] = found
        if LANGSMITH_USAGE in source:
            for key, value in langsmith_cache_tokens(source.get(LANGSMITH_USAGE)).items():
                attributes.setdefault(key, value)
        refs = self._refs()
        if refs.head:
            attributes["vcs.ref.head.revision"] = refs.head
        if refs.branch:
            attributes["vcs.ref.head.name"] = text(refs.branch)
        scope = span.instrumentation_scope
        # Some framework titles interpolate a task description or customer input.
        hide_title = "openinference.span.kind" in source or "langsmith.span.kind" in source
        return ReadableSpan(
            name="framework.span" if hide_title else text(span.name or ""),
            context=span.context,
            parent=span.parent,
            resource=self.resources.for_copy(span.resource),
            attributes=attributes,
            events=(),
            links=(),
            kind=span.kind,
            status=Status(status),
            start_time=span.start_time,
            end_time=span.end_time,
            instrumentation_scope=InstrumentationScope(scope.name, scope.version) if scope else None,
        )

    def on_end(self, span: ReadableSpan) -> None:
        if self._closed:
            return
        try:
            found = self.copy(span)
            if found is not None:
                self.batch.on_end(found)
        except Exception as exc:
            debug("span copy skipped: %s: %s", type(exc).__name__, exc)

    def send(self, span: ReadableSpan) -> None:
        """Queue a span the package built itself (refs records, checks)."""
        if self._closed:
            return
        try:
            self.batch.on_end(span)
        except Exception as exc:
            debug("record skipped: %s", exc)

    def shutdown(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
        try:
            self.batch.shutdown()
        except Exception as exc:
            debug("shutdown: %s", exc)

    def force_flush(self, timeout_millis: int = 30000) -> bool:
        if self._closed:
            return True
        try:
            return self.batch.force_flush(timeout_millis)
        except Exception:
            return False
