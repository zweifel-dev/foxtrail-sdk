"""FoxtrailSpanProcessor with real SDK spans."""

import json

import pytest
from conftest import decode_spans
from helpers import HEAD1, HEAD2, Setup, never_key, survey
from opentelemetry.sdk.resources import Resource
from opentelemetry.trace import SpanKind, Status, StatusCode

from foxtrail_sdk.exporter import FoxtrailExporter
from foxtrail_sdk.processor import error_type_from_events, langsmith_cache_tokens
from foxtrail_sdk.vcs import Refs


@pytest.fixture
def setup():
    s = Setup()
    yield s
    s.close()


@pytest.mark.parametrize("framework", sorted(survey()))
def test_survey_spans_leave_no_content(setup, framework):
    spans = survey()[framework]
    for spec in spans:
        setup.emit(spec)
    out = setup.exported()
    assert out, framework
    body = FoxtrailExporter.encode(out)
    assert b"CONTENT" not in body
    for view in decode_spans(body):
        assert not view.events and not view.links
        assert view.status_message == ""
        for key in view.attrs:
            assert not never_key(key), (framework, key)
        assert view.attrs["vcs.ref.head.revision"] == HEAD1
        assert view.attrs["vcs.ref.head.name"] == "main"
        assert view.resource["foxtrail.agent"] == "orders-bot"
        assert view.resource["foxtrail.autonomous"] is True
    # the team's exporter still sees everything, content included
    team = setup.team.get_finished_spans()
    assert len(team) == len(spans)


def test_copy_fields(setup):
    tracer = setup.tracer
    with tracer.start_as_current_span("invoke_agent orders_agent", kind=SpanKind.CLIENT,
                                      attributes={"gen_ai.operation.name": "invoke_agent",
                                                  "gen_ai.agent.name": "orders_agent"}) as parent:
        with tracer.start_as_current_span("x" * 300, attributes={
            "gen_ai.operation.name": "chat", "gen_ai.request.model": "m" * 300,
            "gen_ai.usage.input_tokens": 11, "gen_ai.input.messages": "secret prompt",
            "gen_ai.tool.status": "success",
        }) as child:
            child.add_event("gen_ai.user.message", {"content": "secret"})
            child.set_status(Status(StatusCode.ERROR, "Traceback: secret"))
    out = {s.name[:5]: s for s in setup.exported()}
    copy = out["x" * 5]
    assert len(copy.name) == 200
    assert copy.attributes["gen_ai.request.model"] == "m" * 200
    assert copy.attributes["gen_ai.usage.input_tokens"] == 11
    assert "gen_ai.input.messages" not in copy.attributes
    assert copy.events == () or len(copy.events) == 0
    assert copy.status.status_code == StatusCode.ERROR and copy.status.description is None
    assert copy.parent.span_id == parent.get_span_context().span_id
    assert copy.context.trace_id == parent.get_span_context().trace_id
    assert out["invok"].kind == SpanKind.CLIENT
    assert copy.instrumentation_scope.name == "survey"


@pytest.mark.parametrize("attributes", [
    {"openinference.span.kind": "AGENT", "graph.node.id": "refund-checker"},
    {"openinference.span.kind": "TOOL", "tool.name": "lookup"},
    {"langsmith.span.kind": "chain", "gen_ai.operation.name": "chain",
     "langsmith.metadata.lc_agent_name": "refund-checker"},
])
def test_task_title_is_replaced_only_on_the_foxtrail_copy(setup, attributes):
    title = "Review refund for order A-1001 from customer@example.com"
    setup.tracer.start_span(title, attributes=attributes).end()
    copy, = setup.exported()
    original, = setup.team.get_finished_spans()
    assert original.name == title
    assert copy.name == "framework.span"
    assert copy.context.span_id == original.context.span_id
    assert all(copy.attributes[key] == value for key, value in attributes.items())
    body = FoxtrailExporter.encode([copy])
    assert b"customer@example.com" not in body and b"A-1001" not in body


def test_error_type_from_exception_event(setup):
    span = setup.tracer.start_span("execute_tool lookup_order", attributes={"gen_ai.operation.name": "execute_tool"})
    try:
        raise RuntimeError("orders service down: customer jane@example.com")
    except RuntimeError as exc:
        span.record_exception(exc)
        span.set_status(Status(StatusCode.ERROR, str(exc)))
    span.end()
    copy = setup.exported()[0]
    assert copy.attributes["error.type"] == "RuntimeError"
    body = FoxtrailExporter.encode([copy])
    assert b"jane@example.com" not in body and b"orders service down" not in body


def test_error_type_kept_when_framework_sets_it(setup):
    span = setup.tracer.start_span("execute_tool", attributes={"gen_ai.operation.name": "execute_tool",
                                                               "error.type": "ValueError"})
    span.record_exception(RuntimeError("x"))
    span.set_status(Status(StatusCode.ERROR))
    span.end()
    assert setup.exported()[0].attributes["error.type"] == "ValueError"


def test_no_error_type_on_ok_span(setup):
    span = setup.tracer.start_span("execute_tool", attributes={"gen_ai.operation.name": "execute_tool"})
    span.record_exception(RuntimeError("handled"))
    span.end()
    assert "error.type" not in setup.exported()[0].attributes


def test_error_type_ignores_free_text():
    class E:
        name = "exception"
        attributes = {"exception.type": "Error: the customer's address is 1 Main St"}

    class S:
        events = [E()]

    assert error_type_from_events(S()) is None
    E.attributes = {"exception.type": "requests.exceptions.HTTPError"}
    assert error_type_from_events(S()) == "HTTPError"


def test_langsmith_cache_tokens(setup):
    usage = json.dumps({"input_tokens": 11, "output_tokens": 7,
                        "input_token_details": {"cache_read": 3, "cache_creation": 2}})
    setup.tracer.start_span("ChatModel", attributes={
        "langsmith.span.kind": "llm", "gen_ai.operation.name": "chat",
        "gen_ai.usage.total_tokens": 18,
        "langsmith.metadata.usage_metadata": usage,
    }).end()
    copy = setup.exported()[0]
    assert copy.attributes["gen_ai.usage.cache_read.input_tokens"] == 3
    assert copy.attributes["gen_ai.usage.cache_creation.input_tokens"] == 2
    assert copy.attributes["gen_ai.usage.total_tokens"] == 18
    assert "langsmith.metadata.usage_metadata" not in copy.attributes
    assert langsmith_cache_tokens("not json") == {}
    assert langsmith_cache_tokens('{"input_token_details": {"cache_read": "3"}}') == {}


@pytest.mark.parametrize("marker,key", [
    ({"langsmith.span.kind": "llm"}, "gen_ai.usage.total_tokens"),
    ({"openinference.span.kind": "LLM"}, "llm.token_count.total"),
])
def test_only_integer_totals_reach_the_wire(setup, marker, key):
    totals = [18, "private-content", 2**63]
    for total in totals:
        setup.tracer.start_span("private-title", attributes={**marker, key: total}).end()
    body = FoxtrailExporter.encode(setup.exported())
    assert b"private-" not in body
    spans = decode_spans(body)
    assert [span.attrs.get(key) for span in spans] == [18, None, None]
    assert [s.attributes[key] for s in setup.team.get_finished_spans()] == totals


def test_head_read_at_span_end():
    current = {"refs": Refs("https://github.com/acme/orders.git", "main", HEAD1)}
    s = Setup(refs=lambda: current["refs"])
    try:
        span = s.tracer.start_span("invoke_agent", attributes={"gen_ai.operation.name": "invoke_agent"})
        s.tracer.start_span("chat", attributes={"gen_ai.operation.name": "chat"}).end()
        current["refs"] = Refs("https://github.com/acme/orders.git", "feature/x", HEAD2)
        span.end()
        out = {c.name: c for c in s.exported()}
        assert out["chat"].attributes["vcs.ref.head.revision"] == HEAD1
        assert out["invoke_agent"].attributes["vcs.ref.head.revision"] == HEAD2
        assert out["invoke_agent"].attributes["vcs.ref.head.name"] == "feature/x"
    finally:
        s.close()


def test_non_agent_spans_are_not_sent(setup):
    setup.tracer.start_span("GET /orders/{id}", attributes={"http.method": "GET"}).end()
    setup.tracer.start_span("SELECT orders").end()
    assert setup.exported() == []
    assert len(setup.team.get_finished_spans()) == 2


def test_resource_merged_into_copy_only():
    team = Resource.create({"service.name": "orders-api", "host.name": "build-7",
                            "process.command_line": "python agent.py --token=abc", "deployment.environment": "prod"})
    s = Setup(team_resource=team)
    try:
        s.tracer.start_span("chat", attributes={"gen_ai.operation.name": "chat"}).end()
        copy = s.exported()[0]
        attrs = dict(copy.resource.attributes)
        assert attrs["service.name"] == "orders-api"
        assert attrs["deployment.environment"] == "prod"
        assert attrs["telemetry.distro.name"] == "foxtrail-sdk"
        assert attrs["foxtrail.agent"] == "orders-bot" and attrs["foxtrail.step"] == "triage"
        assert attrs["vcs.repository.url.full"] == "https://github.com/acme/orders.git"
        assert "host.name" not in attrs and "process.command_line" not in attrs
        # the team's spans keep the team's resource, unchanged
        team_span = s.team.get_finished_spans()[0]
        assert "foxtrail.agent" not in team_span.resource.attributes
        assert team_span.resource.attributes["host.name"] == "build-7"
    finally:
        s.close()


def test_unknown_service_name_falls_back_to_agent():
    s = Setup(team_resource=Resource.create({}))
    try:
        s.tracer.start_span("chat", attributes={"gen_ai.operation.name": "chat"}).end()
        assert s.exported()[0].resource.attributes["service.name"] == "orders-bot"
    finally:
        s.close()


def test_on_end_never_raises(setup, monkeypatch):
    monkeypatch.setattr(setup.processor, "copy", lambda span: 1 / 0)
    setup.tracer.start_span("chat", attributes={"gen_ai.operation.name": "chat"}).end()
    assert len(setup.team.get_finished_spans()) == 1


def test_refs_failure_does_not_stop_the_span():
    def broken():
        raise OSError("disk gone")

    s = Setup(refs=broken)
    try:
        s.tracer.start_span("chat", attributes={"gen_ai.operation.name": "chat"}).end()
        assert s.exported() == []  # copy skipped, quietly
        assert len(s.team.get_finished_spans()) == 1
    finally:
        s.close()


def test_shutdown_is_idempotent(setup):
    setup.processor.shutdown()
    setup.processor.shutdown()
    setup.tracer.start_span("chat", attributes={"gen_ai.operation.name": "chat"}).end()
    assert setup.processor.force_flush() is True
