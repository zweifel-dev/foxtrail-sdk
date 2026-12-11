"""OTLP/HTTP protobuf to Foxtrail: gzip, bearer token, nothing else.

This uses OpenTelemetry's own span encoder but posts the body itself
instead of using `OTLPSpanExporter`, because that exporter also reads the
process's `OTEL_EXPORTER_OTLP_HEADERS`, `..._CERTIFICATE` and
`..._CLIENT_KEY` settings. Those belong to the team's own backend (a
Honeycomb or New Relic API key, for example) and must never be sent to
Foxtrail, nor should their CA file be used to reach it.

Export runs on the batch processor's thread, never in the agent's path.
Failures are silent unless FOXTRAIL_DEBUG=1.
"""

from __future__ import annotations

import gzip
import threading
import time
from typing import Optional, Sequence, Tuple

from opentelemetry import context as otel_context
from opentelemetry.exporter.otlp.proto.common.trace_encoder import encode_spans
from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult

from ._version import DISTRO_NAME, __version__
from .log import debug

RETRY_STATUS = (429, 502, 503, 504)
USER_AGENT = f"{DISTRO_NAME}/{__version__} (python)"


def _suppressed_context():
    ctx = otel_context.get_current()
    key = getattr(otel_context, "_SUPPRESS_INSTRUMENTATION_KEY", None)
    if key is not None:
        ctx = otel_context.set_value(key, True, ctx)
    try:  # set by opentelemetry-instrumentation, when installed
        from opentelemetry.instrumentation.utils import _SUPPRESS_HTTP_INSTRUMENTATION_KEY

        ctx = otel_context.set_value(_SUPPRESS_HTTP_INSTRUMENTATION_KEY, True, ctx)
    except Exception:
        pass
    return ctx


class Unreachable(Exception):
    """The request never got an answer (DNS, refused, TLS, timeout)."""


class FoxtrailExporter(SpanExporter):
    def __init__(self, endpoint: str, token: str, timeout: float = 5.0):
        self.endpoint = endpoint
        self._token = token
        self.timeout = timeout
        self._session = None
        self._lock = threading.Lock()
        self._shutdown = False

    def _http(self):
        with self._lock:
            if self._session is None:
                import requests

                session = requests.Session()
                # The team's proxy settings apply; their OTEL_* settings don't.
                self._session = session
            return self._session

    def post(self, body: bytes) -> Tuple[int, str]:
        """POST an encoded ExportTraceServiceRequest. Returns (status,
        text). Raises `Unreachable` when there is no answer."""
        token = otel_context.attach(_suppressed_context())
        try:
            try:
                response = self._http().post(
                    self.endpoint,
                    data=gzip.compress(body),
                    headers={
                        "Content-Type": "application/x-protobuf",
                        "Content-Encoding": "gzip",
                        "Authorization": f"Bearer {self._token}",
                        "User-Agent": USER_AGENT,
                    },
                    timeout=self.timeout,
                )
            except Exception as exc:
                raise Unreachable(f"{type(exc).__name__}: {exc}") from exc
            try:
                text = response.text[:500]
            except Exception:
                text = ""
            return response.status_code, text
        finally:
            otel_context.detach(token)

    @staticmethod
    def encode(spans: Sequence[ReadableSpan]) -> bytes:
        return encode_spans(spans).SerializePartialToString()

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        if self._shutdown or not spans:
            return SpanExportResult.SUCCESS if not spans else SpanExportResult.FAILURE
        try:
            body = self.encode(spans)
        except Exception as exc:
            debug("could not encode %d spans: %s", len(spans), exc)
            return SpanExportResult.FAILURE
        delay = 0.5
        for attempt in range(3):
            try:
                status, text = self.post(body)
            except Unreachable as exc:
                status, text = None, str(exc)
            except Exception as exc:  # never raise into the batch thread
                status, text = None, f"{type(exc).__name__}: {exc}"
            if status is not None and 200 <= status < 300:
                debug("sent %d spans to %s", len(spans), self.endpoint)
                return SpanExportResult.SUCCESS
            retry = status is None or status in RETRY_STATUS
            debug("export to %s failed (%s): %s", self.endpoint, status or "no answer", text[:200])
            if not retry or self._shutdown or attempt == 2:
                break
            time.sleep(delay)
            delay *= 2
        return SpanExportResult.FAILURE

    def shutdown(self) -> None:
        self._shutdown = True
        session, self._session = self._session, None
        if session is not None:
            try:
                session.close()
            except Exception:
                pass

    def force_flush(self, timeout_millis: int = 30000) -> bool:
        return True

