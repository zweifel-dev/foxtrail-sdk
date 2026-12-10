"""A program that already sends OpenTelemetry somewhere else.

    pip install foxtrail-agent-trail strands-agents
    export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
    python existing_provider_example.py

Your provider and exporter stay exactly as they are and keep receiving
everything. start() adds Foxtrail as a second destination, which gets
only the fields in docs/what-is-sent.md.
"""

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

# Your existing setup (a collector, Datadog, New Relic, Honeycomb, ...)
provider = TracerProvider(resource=Resource.create({"service.name": "orders-service"}))
provider.add_span_processor(
    BatchSpanProcessor(OTLPSpanExporter(endpoint="https://otel-collector.example.com/v1/traces"))
)
trace.set_tracer_provider(provider)

import foxtrail_trail  # noqa: E402

foxtrail_trail.start(agent="orders-assistant")

from strands import Agent  # noqa: E402

agent = Agent(name="orders_agent", system_prompt="You answer questions about Acme orders.")
print(agent("Which Acme orders ship today?"))
