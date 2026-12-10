"""start(), shutdown(), the provider rules, the exporter and never-raise
behaviour, against the local capture server."""

import logging
import socket

import pytest
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import NoOpTracerProvider

import foxtrail_trail
from foxtrail_trail import provider, runtime
from foxtrail_trail.exporter import FoxtrailExporter


def _chat(name="chat orders-model"):
    tracer = trace.get_tracer("test")
    with tracer.start_as_current_span(name, attributes={"gen_ai.operation.name": "chat",
                                                        "gen_ai.input.messages": "secret"}):
        pass


def _start(server, **kw):
    return foxtrail_trail.start(url=server.url, token="foxtrail_otel_test", **kw)


def test_not_configured_warns_once_and_does_nothing(caplog):
    caplog.set_level(logging.WARNING, logger="foxtrail_trail")
    assert foxtrail_trail.start() is False
    assert foxtrail_trail.start() is False
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "FOXTRAIL_URL and FOXTRAIL_TOKEN" in warnings[0].getMessage()
    assert isinstance(trace.get_tracer_provider(), trace.ProxyTracerProvider)
    assert foxtrail_trail.span_processor() is None
    foxtrail_trail.shutdown()
    assert foxtrail_trail.flush() is True


def test_disabled(monkeypatch, server, caplog):
    monkeypatch.setenv("FOXTRAIL_DISABLED", "1")
    caplog.set_level(logging.WARNING, logger="foxtrail_trail")
    assert _start(server) is False
    assert not caplog.records
    assert isinstance(trace.get_tracer_provider(), trace.ProxyTracerProvider)


def test_installs_provider_and_sends(server, repo, monkeypatch):
    monkeypatch.chdir(repo)
    assert _start(server, agent="orders-bot", step="triage") is True
    assert runtime.current().mode == provider.OWN
    assert isinstance(trace.get_tracer_provider(), TracerProvider)
    _chat()
    _chat("GET /orders")  # agent span too (has the marker)
    trace.get_tracer("web").start_span("GET /health").end()  # not an agent span
    foxtrail_trail.flush()
    req = server.requests[0]
    assert req.path == "/api/otel/v1/traces"
    assert req.headers["Authorization"] == "Bearer foxtrail_otel_test"
    assert req.headers["Content-Type"] == "application/x-protobuf"
    assert req.headers["Content-Encoding"] == "gzip"
    spans = server.spans()
    assert sorted(s.name for s in spans) == ["GET /orders", "chat orders-model"]
    s = spans[0]
    assert "gen_ai.input.messages" not in s.attrs
    assert s.resource["foxtrail.agent"] == "orders-bot"
    assert s.resource["telemetry.distro.name"] == "foxtrail-agent-trail"
    assert s.resource["vcs.repository.url.full"] == "https://github.com/acme/orders.git"
    assert s.resource["vcs.ref.head.name"] == "main"
    assert s.attrs["vcs.ref.head.name"] == "main"
    assert len(s.attrs["vcs.ref.head.revision"]) == 40


def test_start_is_idempotent(server):
    assert _start(server) is True
    trail = runtime.current()
    assert _start(server, agent="other") is True
    assert foxtrail_trail.start() is True
    assert runtime.current() is trail
    tp = trace.get_tracer_provider()
    assert sum(p is trail.processor for p in tp._active_span_processor._span_processors) == 1


def test_joins_existing_sdk_provider(server):
    team_exporter = InMemorySpanExporter()
    team = TracerProvider()
    team.add_span_processor(SimpleSpanProcessor(team_exporter))
    trace.set_tracer_provider(team)
    assert _start(server) is True
    assert runtime.current().mode == provider.ATTACHED
    assert trace.get_tracer_provider() is team
    _chat()
    foxtrail_trail.flush()
    assert [s.name for s in server.spans()] == ["chat orders-model"]
    # the team's own export is unchanged, content included
    mine = team_exporter.get_finished_spans()
    assert len(mine) == 1 and mine[0].attributes["gen_ai.input.messages"] == "secret"


def test_non_sdk_provider_is_left_alone(server):
    trace.set_tracer_provider(NoOpTracerProvider())
    assert _start(server) is True
    assert runtime.current().mode == provider.MANUAL
    assert isinstance(trace.get_tracer_provider(), NoOpTracerProvider)
    processor = foxtrail_trail.span_processor()
    assert processor is not None
    # the team can add it to a provider of their own
    mine = TracerProvider()
    mine.add_span_processor(processor)
    with mine.get_tracer("x").start_as_current_span("chat", attributes={"gen_ai.operation.name": "chat"}):
        pass
    foxtrail_trail.flush()
    assert [s.name for s in server.spans()] == ["chat"]
    mine.shutdown()


def test_program_provider_set_later_takes_over(server):
    assert _start(server) is True
    ours = trace.get_tracer_provider()
    team_exporter = InMemorySpanExporter()
    team = TracerProvider()
    team.add_span_processor(SimpleSpanProcessor(team_exporter))
    trace.set_tracer_provider(team)  # the program's own setup, after start()
    assert trace.get_tracer_provider() is team is not ours
    _chat()
    foxtrail_trail.flush()
    assert len(team_exporter.get_finished_spans()) == 1
    assert [s.name for s in server.spans()] == ["chat orders-model"]
    # a third provider is refused as usual
    trace.set_tracer_provider(TracerProvider())
    assert trace.get_tracer_provider() is team


def test_shutdown_flushes_and_is_idempotent(server):
    assert _start(server) is True
    _chat()
    foxtrail_trail.shutdown()
    foxtrail_trail.shutdown()
    assert len(server.spans()) == 1
    _chat()  # after shutdown: dropped quietly


def test_start_never_raises(monkeypatch, server):
    monkeypatch.setattr(provider, "attach", lambda *a: 1 / 0)
    assert _start(server) is False


def _closed_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def test_export_failures_are_silent(server, caplog):
    caplog.set_level(logging.DEBUG)
    server.status = 500
    assert _start(server) is True
    _chat()
    assert foxtrail_trail.flush() in (True, False)
    assert len(server.requests) == 1  # 500 is not retried
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]


def test_unreachable_is_silent(caplog):
    caplog.set_level(logging.DEBUG)
    exporter = FoxtrailExporter(f"http://127.0.0.1:{_closed_port()}/api/otel/v1/traces", "t", timeout=1)
    from helpers import Setup

    s = Setup()
    try:
        s.tracer.start_span("chat", attributes={"gen_ai.operation.name": "chat"}).end()
        spans = s.exported()
    finally:
        s.close()
    from opentelemetry.sdk.trace.export import SpanExportResult

    assert exporter.export(spans) == SpanExportResult.FAILURE
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]


def test_retries_on_503(server):
    server.status = 503
    exporter = FoxtrailExporter(server.url + "/api/otel/v1/traces", "t", timeout=2)
    from helpers import Setup

    s = Setup()
    s.tracer.start_span("chat", attributes={"gen_ai.operation.name": "chat"}).end()
    spans = s.exported()
    s.close()
    exporter.export(spans)
    assert len(server.requests) == 3


def test_team_otlp_settings_never_reach_foxtrail(server, monkeypatch):
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_HEADERS", "x-honeycomb-team=team-secret,api-key=nr-secret")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_TRACES_HEADERS", "dd-api-key=dd-secret")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_CERTIFICATE", "/nonexistent/ca.pem")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "http://127.0.0.1:9/elsewhere")
    assert _start(server) is True
    _chat()
    foxtrail_trail.flush()
    req = server.requests[0]
    assert req.path == "/api/otel/v1/traces"
    joined = " ".join(f"{k}={v}" for k, v in req.headers.items()).lower()
    assert "secret" not in joined
    assert "x-honeycomb-team" not in joined and "dd-api-key" not in joined


def test_debug_logs_export_failures(monkeypatch, server, capsys):
    monkeypatch.setenv("FOXTRAIL_DEBUG", "1")
    server.status = 401
    assert _start(server) is True
    _chat()
    foxtrail_trail.flush()
    assert "failed (401)" in capsys.readouterr().err


@pytest.mark.parametrize("bad", [None, 3, object()])
def test_processor_handles_odd_spans(bad):
    from helpers import Setup

    s = Setup()
    try:
        s.processor.on_end(bad)  # not a span at all
        s.processor.on_start(bad)
    finally:
        s.close()
