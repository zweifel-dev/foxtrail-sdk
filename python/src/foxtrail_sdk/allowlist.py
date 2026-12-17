"""What leaves the machine: the structural attributes Foxtrail reads.

Everything not named here is dropped before export: prompts, model
outputs, messages, system instructions, tool arguments and results, tool
schemas, error messages and stack traces, span events, links, status
descriptions, user ids and anything a framework adds later.

docs/what-is-sent.md lists the same keys; a test keeps the two in step.
"""

from __future__ import annotations

from typing import Any, Mapping, Optional, Tuple

MAX_TEXT = 200
MAX_ITEMS = 32

SPAN_ATTRIBUTES = frozenset(
    {
        # OpenTelemetry GenAI conventions (Strands, Microsoft Agent Framework,
        # Google ADK, Pydantic AI, LangSmith, OpenTelemetry contrib)
        "gen_ai.operation.name",
        "gen_ai.agent.name",
        "gen_ai.agent.id",
        "gen_ai.workflow.name",
        "gen_ai.request.model",
        "gen_ai.response.model",
        "gen_ai.provider.name",
        "gen_ai.system",
        "gen_ai.usage.input_tokens",
        "gen_ai.usage.output_tokens",
        "gen_ai.usage.total_tokens",
        "gen_ai.usage.prompt_tokens",
        "gen_ai.usage.completion_tokens",
        "gen_ai.usage.cache_read.input_tokens",
        "gen_ai.usage.cache_creation.input_tokens",
        "gen_ai.usage.reasoning.output_tokens",
        "gen_ai.tool.name",
        "gen_ai.tool.call.id",
        "gen_ai.tool.type",
        "gen_ai.tool.status",
        "error.type",
        "operation.cost",
        # OpenInference (Arize, Phoenix; OpenAI Agents bridge)
        "openinference.span.kind",
        "llm.model_name",
        "llm.system",
        "llm.provider",
        "llm.token_count.prompt",
        "llm.token_count.completion",
        "llm.token_count.total",
        "llm.token_count.prompt_details.cache_read",
        "llm.token_count.prompt_details.cache_write",
        "llm.token_count.completion_details.reasoning",
        "tool.name",
        "agent.name",
        "graph.node.id",
        # LangSmith (LangChain, LangGraph)
        "langsmith.span.kind",
        "langsmith.metadata.lc_agent_name",
        "langsmith.metadata.ls_model_name",
        "langsmith.metadata.ls_provider",
        # Vercel AI SDK
        "ai.operationId",
        "ai.telemetry.functionId",
        "ai.model.id",
        "ai.model.provider",
        "ai.response.model",
        "ai.usage.inputTokens",
        "ai.usage.outputTokens",
        "ai.usage.promptTokens",
        "ai.usage.completionTokens",
        "ai.usage.cachedInputTokens",
        "ai.toolCall.name",
        "ai.toolCall.id",
        # Mastra
        "mastra.span.type",
    }
)

#: Any key starting with one of these is kept too.
SPAN_PREFIXES: Tuple[str, ...] = ("vcs.", "foxtrail.")

#: Resource attributes kept on the copy Foxtrail receives. Host, process,
#: container, cloud and user attributes of the team's own resource are not
#: sent.
RESOURCE_ATTRIBUTES = frozenset(
    {
        "service.name",
        "service.namespace",
        "service.version",
        "deployment.environment",
        "deployment.environment.name",
        "telemetry.sdk.name",
        "telemetry.sdk.language",
        "telemetry.sdk.version",
        "telemetry.distro.name",
        "telemetry.distro.version",
    }
)

#: A span is sent only when it carries one of these (or a `foxtrail.*`
#: key): it belongs to an agent framework. A web request or database span
#: of the same process is not sent at all.
MARKERS = frozenset(
    {
        "gen_ai.operation.name",
        "gen_ai.agent.name",
        "gen_ai.tool.name",
        "openinference.span.kind",
        "langsmith.span.kind",
        "ai.operationId",
        "mastra.span.type",
    }
)

#: Usage JSON LangSmith puts on model spans; read for cache tokens, never sent.
LANGSMITH_USAGE = "langsmith.metadata.usage_metadata"


def span_key_allowed(key: str) -> bool:
    return key in SPAN_ATTRIBUTES or key.startswith(SPAN_PREFIXES)


def resource_key_allowed(key: str) -> bool:
    return key in RESOURCE_ATTRIBUTES or key.startswith(SPAN_PREFIXES)


def is_agent_span(attributes: Optional[Mapping[str, Any]]) -> bool:
    if not attributes:
        return False
    for key in attributes:
        if key in MARKERS or key.startswith("foxtrail."):
            return True
    return False


def text(value: str, limit: int = MAX_TEXT) -> str:
    return value if len(value) <= limit else value[:limit]


def clean_value(value: Any) -> Any:
    """`value` cut to size, or None when it is not a plain scalar or a list
    of them."""
    if isinstance(value, bool) or isinstance(value, (int, float)):
        return value
    if isinstance(value, str):
        return text(value)
    if isinstance(value, (list, tuple)):
        items = []
        for item in list(value)[:MAX_ITEMS]:
            item = clean_value(item)
            if item is None or isinstance(item, tuple):
                return None
            items.append(item)
        if len({type(i) for i in items}) > 1:
            return None
        return tuple(items)
    return None


def filter_attributes(attributes: Optional[Mapping[str, Any]], resource: bool = False) -> dict:
    allowed = resource_key_allowed if resource else span_key_allowed
    out = {}
    for key, value in (attributes or {}).items():
        if not allowed(key):
            continue
        if key in ("gen_ai.usage.total_tokens", "llm.token_count.total"):
            # OTLP AnyValue.int_value is signed 64-bit. Never coerce text or booleans.
            if type(value) is not int or not 0 <= value < 2**63:
                continue
        value = clean_value(value)
        if value is not None:
            out[key] = value
    return out
