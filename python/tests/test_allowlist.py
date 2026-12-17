"""The allowlist against every attribute set the survey recorded."""

import pytest
from helpers import never_key, survey

from foxtrail_sdk import allowlist
from foxtrail_sdk.allowlist import clean_value, filter_attributes, is_agent_span, span_key_allowed

FRAMEWORKS = sorted(survey())

#: Copied from plan.md, "Contract between the package and the intake".
CONTRACT = {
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
    "langsmith.span.kind",
    "langsmith.metadata.lc_agent_name",
    "langsmith.metadata.ls_model_name",
    "langsmith.metadata.ls_provider",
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
    "mastra.span.type",
}

#: The key each framework marks its operations with.
MARKER = {
    "strands": "gen_ai.operation.name",
    "langchain": "langsmith.span.kind",
    "openai_agents_openinference": "openinference.span.kind",
    "openai_agents_contrib": "gen_ai.operation.name",
    "agent_framework": "gen_ai.operation.name",
    "google_adk": "gen_ai.operation.name",
    "pydantic_ai": "gen_ai.operation.name",
}


def test_allowlist_matches_the_contract():
    assert allowlist.SPAN_ATTRIBUTES == CONTRACT
    assert allowlist.SPAN_PREFIXES == ("vcs.", "foxtrail.")
    for key in allowlist.SPAN_ATTRIBUTES:
        assert not never_key(key), key


@pytest.mark.parametrize("framework", FRAMEWORKS)
def test_content_keys_never_pass(framework):
    seen = 0
    for span in survey()[framework]:
        kept = filter_attributes(span["attributes"])
        for key, value in kept.items():
            assert not never_key(key), (framework, key)
            assert not (isinstance(value, str) and "CONTENT" in value), (framework, key)
        for key in span["attributes"]:
            if never_key(key):
                seen += 1
                assert key not in kept
    if framework != "openai_agents_contrib" or seen:
        assert seen > 0, "the survey recorded content keys for every framework"


@pytest.mark.parametrize("framework", FRAMEWORKS)
def test_operation_markers_pass(framework):
    spans = survey()[framework]
    marked = [s for s in spans if MARKER[framework] in s["attributes"]]
    assert marked
    for span in marked:
        kept = filter_attributes(span["attributes"])
        assert kept[MARKER[framework]] == span["attributes"][MARKER[framework]]
        assert is_agent_span(span["attributes"])


@pytest.mark.parametrize("framework", FRAMEWORKS)
def test_structural_fields_pass(framework):
    kept = {}
    for span in survey()[framework]:
        kept.update(filter_attributes(span["attributes"]))
    names = {"gen_ai.agent.name", "agent.name", "langsmith.metadata.lc_agent_name", "gen_ai.workflow.name"}
    models = {"gen_ai.request.model", "llm.model_name"}
    tokens = {"gen_ai.usage.input_tokens", "llm.token_count.prompt"}
    tools = {"gen_ai.tool.name", "tool.name"}
    assert models & set(kept), framework
    assert tokens & set(kept), framework
    assert tools & set(kept), framework
    if framework != "langchain":
        assert names & set(kept) or framework == "openai_agents_contrib", framework


def test_only_allowlisted_keys_pass():
    for spans in survey().values():
        for span in spans:
            for key in filter_attributes(span["attributes"]):
                assert span_key_allowed(key)


def test_prefixes_and_unknown_keys():
    assert span_key_allowed("vcs.ref.head.revision")
    assert span_key_allowed("foxtrail.agent")
    assert not span_key_allowed("vcs")
    assert not span_key_allowed("gen_ai.something_new")
    assert not span_key_allowed("http.url")


@pytest.mark.parametrize("key", ["gen_ai.usage.total_tokens", "llm.token_count.total"])
def test_token_totals_are_nonnegative_otlp_integers(key):
    for value in (0, 18, 2**63 - 1):
        assert filter_attributes({key: value}) == {key: value}
    for value in ("private-content", "18", True, [18], 1.5, -1, 2**63):
        assert not filter_attributes({key: value})


def test_values_are_cut_to_size():
    assert clean_value("x" * 500) == "x" * 200
    assert clean_value(True) is True and clean_value(3) == 3 and clean_value(1.5) == 1.5
    assert clean_value(["a" * 300, "b"]) == ("a" * 200, "b")
    assert len(clean_value(list(range(100)))) == allowlist.MAX_ITEMS
    assert clean_value({"a": 1}) is None
    assert clean_value([{"a": 1}]) is None
    assert clean_value(b"bytes") is None


def test_resource_filter_drops_host_and_process():
    kept = filter_attributes(
        {"service.name": "orders", "host.name": "laptop-7", "process.command_line": "python agent.py --key=x",
         "process.owner": "someone", "telemetry.sdk.language": "python", "foxtrail.agent": "a",
         "vcs.repository.url.full": "https://github.com/acme/orders"},
        resource=True,
    )
    assert kept == {"service.name": "orders", "telemetry.sdk.language": "python", "foxtrail.agent": "a",
                    "vcs.repository.url.full": "https://github.com/acme/orders"}


def test_non_agent_spans_are_not_agent_spans():
    assert not is_agent_span({"http.method": "GET", "http.route": "/orders/{id}"})
    assert not is_agent_span(None)
    assert is_agent_span({"foxtrail.check": True})
    assert is_agent_span({"ai.operationId": "ai.generateText"})
    assert is_agent_span({"mastra.span.type": "agent_run"})
