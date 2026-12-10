"""`foxtrail.refs` records: the commits a Claude Code session made.

A span named `foxtrail.refs`, kind INTERNAL, zero duration, in a trace of
its own, with `foxtrail.harness=claude_code`, `session.id`,
`vcs.ref.head.revision` and `vcs.ref.head.name`. Sent when the checkout's
head or branch moves during a session, and once when it ends. Built here
and queued on the package's own batch processor only: it never goes
through the global tracer, so the team's other backends never see it.
"""

from __future__ import annotations

import random
import threading
import time
from typing import Dict, Optional

from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.util.instrumentation import InstrumentationScope
from opentelemetry.trace import SpanContext, SpanKind, TraceFlags

from ._version import __version__
from .vcs import Refs

NAME = "foxtrail.refs"
HARNESS = "claude_code"
_SCOPE = InstrumentationScope("foxtrail_trail", __version__)
_rng = random.SystemRandom()


def record(session_id: str, refs: Refs, resource, at_ns: Optional[int] = None) -> ReadableSpan:
    at = at_ns or time.time_ns()
    attrs: Dict[str, object] = {"foxtrail.harness": HARNESS, "session.id": str(session_id)[:200]}
    if refs.head:
        attrs["vcs.ref.head.revision"] = refs.head
    if refs.branch:
        attrs["vcs.ref.head.name"] = refs.branch[:200]
    if refs.repository_url:
        attrs["vcs.repository.url.full"] = refs.repository_url
    context = SpanContext(
        trace_id=_rng.getrandbits(128) or 1,
        span_id=_rng.getrandbits(64) or 1,
        is_remote=False,
        trace_flags=TraceFlags(TraceFlags.SAMPLED),
    )
    return ReadableSpan(
        name=NAME,
        context=context,
        parent=None,
        resource=resource,
        attributes=attrs,
        kind=SpanKind.INTERNAL,
        start_time=at,
        end_time=at,
        instrumentation_scope=_SCOPE,
    )


class Watcher:
    """Remembers the last head and branch reported per session and sends a
    record when they move (`moved`) or when the session ends (`ended`)."""

    def __init__(self, send, resource, reader_for):
        self._send = send
        self._resource = resource
        self._reader_for = reader_for
        self._seen: Dict[str, tuple] = {}
        self._paths: Dict[str, Optional[str]] = {}
        self._lock = threading.Lock()

    def begin(self, session_id: str, path: Optional[str] = None) -> None:
        """Start watching a session; its starting head is the baseline."""
        if not session_id:
            return
        with self._lock:
            if session_id in self._seen:
                if path:
                    self._paths[session_id] = path
                return
            self._paths[session_id] = path
        refs = self._reader_for(path).refs()
        with self._lock:
            self._seen.setdefault(session_id, (refs.head, refs.branch))

    def moved(self, session_id: str) -> bool:
        """Send a record when the head or branch differs from the last one."""
        if not session_id:
            return False
        if session_id not in self._seen:
            self.begin(session_id)
        refs = self._reader_for(self._paths.get(session_id)).refs()
        now = (refs.head, refs.branch)
        with self._lock:
            if self._seen.get(session_id) == now:
                return False
            self._seen[session_id] = now
        if refs.head or refs.branch:
            self._send(record(session_id, refs, self._resource))
            return True
        return False

    def ended(self, session_id: str) -> None:
        if not session_id:
            return
        if session_id not in self._seen:
            self.begin(session_id)
        refs = self._reader_for(self._paths.get(session_id)).refs()
        with self._lock:
            self._seen[session_id] = (refs.head, refs.branch)
        if refs.head or refs.branch:
            self._send(record(session_id, refs, self._resource))

    def sessions(self):
        with self._lock:
            return list(self._seen)
