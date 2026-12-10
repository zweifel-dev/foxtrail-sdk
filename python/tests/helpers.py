"""Builds real OpenTelemetry SDK spans for the processor tests."""

from __future__ import annotations

import json
import os
from typing import Callable, Optional

from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import SpanKind, Status, StatusCode

from foxtrail_trail.processor import FoxtrailSpanProcessor
from foxtrail_trail.resource import Resources
from foxtrail_trail.settings import Settings
from foxtrail_trail.vcs import Refs

DATA = os.path.join(os.path.dirname(__file__), "data", "survey_spans.json")
HEAD1 = "1111111111111111111111111111111111111111"
HEAD2 = "2222222222222222222222222222222222222222"

#: Keys that carry prompts, outputs, messages, tool inputs or outputs, tool
#: schemas or other free text in the survey: they must never be exported.
NEVER = {
    "gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions",
    "gen_ai.tool.call.arguments", "gen_ai.tool.call.result", "gen_ai.prompt", "gen_ai.completion",
    "gen_ai.tool.definitions", "gen_ai.tool.json_schema", "gen_ai.tool.description",
    "gen_ai.agent.description", "gen_ai.agent.tools", "input.value", "output.value",
    "llm.invocation_parameters", "tool.parameters", "tool.description", "pydantic_ai.all_messages",
    "final_result", "model_request_parameters", "gcp.vertex.agent.llm_request",
    "gcp.vertex.agent.llm_response", "gcp.vertex.agent.tool_call_args", "gcp.vertex.agent.tool_response",
    "langsmith.metadata.usage_metadata", "logfire.msg", "logfire.json_schema",
    "session.id", "gen_ai.conversation.id", "langsmith.metadata.session_id",
    "langsmith.metadata.thread_id", "user.id", "enduser.id",
}
NEVER_PREFIXES = ("llm.input_messages.", "llm.output_messages.", "llm.tools.", "exception.")

KINDS = {k.name: k for k in SpanKind}


def survey():
    with open(DATA) as f:
        return json.load(f)


class Setup:
    """A team provider with its own in-memory exporter, plus Foxtrail's
    processor feeding an in-memory exporter of its own."""

    def __init__(self, refs: Optional[Callable[[], Refs]] = None, settings: Optional[Settings] = None,
                 team_resource: Optional[Resource] = None):
        self.settings = settings or Settings(url="http://127.0.0.1:9", token="t", agent="orders-bot", step="triage")
        self.current = Refs("https://github.com/acme/orders.git", "main", HEAD1)
        self.resources = Resources(self.settings, self.current)
        self.foxtrail = InMemorySpanExporter()
        self.processor = FoxtrailSpanProcessor(
            self.foxtrail, self.resources, refs or (lambda: self.current), schedule_delay_millis=50
        )
        self.team = InMemorySpanExporter()
        self.provider = TracerProvider(
            resource=team_resource or Resource.create({"service.name": "orders-api", "host.name": "build-7"})
        )
        self.provider.add_span_processor(SimpleSpanProcessor(self.team))
        self.provider.add_span_processor(self.processor)
        self.tracer = self.provider.get_tracer("survey")

    def emit(self, spec: dict) -> None:
        span = self.tracer.start_span(spec["name"], kind=KINDS.get(spec.get("kind", "INTERNAL"), SpanKind.INTERNAL),
                                      attributes=_attrs(spec.get("attributes", {})))
        for event in spec.get("events", []):
            span.add_event(event["name"], _attrs(event.get("attributes", {})))
        status = spec.get("status", "UNSET")
        if status == "ERROR":
            span.set_status(Status(StatusCode.ERROR, spec.get("status_desc") or "CONTENT status"))
        elif status == "OK":
            span.set_status(Status(StatusCode.OK))
        span.end()

    def exported(self):
        self.processor.force_flush()
        return list(self.foxtrail.get_finished_spans())

    def close(self):
        self.provider.shutdown()


def _attrs(attrs: dict) -> dict:
    out = {}
    for k, v in attrs.items():
        if isinstance(v, (dict,)):
            v = json.dumps(v)
        if isinstance(v, list):
            if not v:
                continue
            if len({type(x) for x in v}) > 1 or isinstance(v[0], (dict, list)):
                v = json.dumps(v)
        if v is None:
            continue
        out[k] = v
    return out


def never_key(key: str) -> bool:
    return key in NEVER or key.startswith(NEVER_PREFIXES)
