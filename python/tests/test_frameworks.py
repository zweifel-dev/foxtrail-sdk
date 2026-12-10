"""Framework switches: LangSmith environment, import hooks, Pydantic AI and
OpenAI Agents switches (with stand-in modules), Claude Code environment."""

import sys
import types
from urllib.parse import unquote

import pytest

from foxtrail_trail import hooks
from foxtrail_trail.frameworks import claude_env, langsmith, openai_agents, pydantic_ai
from foxtrail_trail.resource import parse_resource_attributes
from foxtrail_trail.settings import Settings
from foxtrail_trail.vcs import Refs

SETTINGS = Settings(url="https://foxtrail.example.com", token="foxtrail_otel_abc", agent="orders-bot", step="triage")
REFS = Refs("https://github.com/acme/orders.git", "feature/a,b=c", "a" * 40)


# ------------------------------------------------------------ start()


def test_framework_switch_failure_is_contained(monkeypatch, server):
    import foxtrail_trail
    from foxtrail_trail import frameworks

    monkeypatch.setattr(frameworks.langsmith, "configure", lambda *a: 1 / 0)
    monkeypatch.setattr(frameworks.hooks, "installed", lambda name: True)
    assert foxtrail_trail.start(url=server.url, token="t") is True


def test_switch_on_failure_is_contained(monkeypatch, server):
    import foxtrail_trail
    from foxtrail_trail import frameworks

    monkeypatch.setattr(frameworks, "switch_on", lambda trail: 1 / 0)
    assert foxtrail_trail.start(url=server.url, token="t") is True


# ------------------------------------------------------------ LangSmith


def test_langsmith_not_configured_goes_otel_only():
    env = {}
    assert langsmith.configure(env) == ["LANGSMITH_TRACING", "LANGSMITH_OTEL_ENABLED", "LANGSMITH_OTEL_ONLY"]
    assert env == {"LANGSMITH_TRACING": "true", "LANGSMITH_OTEL_ENABLED": "true", "LANGSMITH_OTEL_ONLY": "true"}


@pytest.mark.parametrize("flag", ["LANGSMITH_TRACING", "LANGCHAIN_TRACING_V2"])
def test_langsmith_in_use_keeps_working(flag):
    env = {flag: "true", "LANGSMITH_API_KEY": "lsv2_key"}
    assert langsmith.configure(env) == ["LANGSMITH_OTEL_ENABLED"]
    assert env == {flag: "true", "LANGSMITH_API_KEY": "lsv2_key", "LANGSMITH_OTEL_ENABLED": "true"}


def test_langsmith_switched_off_is_respected():
    env = {"LANGSMITH_TRACING": "false"}
    assert langsmith.configure(env) == []
    assert env == {"LANGSMITH_TRACING": "false"}


@pytest.mark.parametrize("key, value", [("LANGSMITH_TRACING_MODE", "langsmith"), ("LANGSMITH_OTEL_ENABLED", "false"),
                                        ("LANGSMITH_OTEL_ONLY", "false")])
def test_langsmith_mode_already_chosen(key, value):
    env = {key: value}
    assert langsmith.configure(env) == []
    assert env == {key: value}


def test_langsmith_cache_cleared(monkeypatch):
    cleared = []

    class Cached:
        def cache_clear(self):
            cleared.append(1)

    fake = types.SimpleNamespace(get_env_var=Cached(), get_tracer_project=Cached())
    monkeypatch.setitem(sys.modules, "langsmith.utils", fake)
    langsmith.configure({})
    assert cleared == [1, 1]


# ------------------------------------------------------------ import hooks


def _write_module(tmp_path, name, body):
    (tmp_path / f"{name}.py").write_text(body)


def test_hook_runs_on_import(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(tmp_path))
    _write_module(tmp_path, "acme_late_mod", "VALUE = 1\n")
    seen = []
    hooks.when_imported("acme_late_mod", lambda m: seen.append(m.VALUE))
    assert seen == []
    import acme_late_mod  # noqa: F401

    assert seen == [1]
    sys.modules.pop("acme_late_mod", None)


def test_hook_runs_now_when_already_imported():
    seen = []
    hooks.when_imported("json", lambda m: seen.append(m.__name__))
    assert seen == ["json"]


def test_hook_failure_is_contained(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(tmp_path))
    _write_module(tmp_path, "acme_broken_hook", "VALUE = 2\n")
    hooks.when_imported("acme_broken_hook", lambda m: 1 / 0)
    import acme_broken_hook

    assert acme_broken_hook.VALUE == 2
    sys.modules.pop("acme_broken_hook", None)


def test_installed():
    assert hooks.installed("json")
    assert not hooks.installed("acme_not_a_module_anywhere")


# ------------------------------------------------------------ Pydantic AI, OpenAI Agents


def test_pydantic_ai_instrument_all(monkeypatch):
    class Agent:
        _instrument_default = False
        calls = 0

        @classmethod
        def instrument_all(cls, instrument=True):
            cls.calls += 1
            cls._instrument_default = instrument

    monkeypatch.setitem(sys.modules, "pydantic_ai", types.SimpleNamespace(Agent=Agent))
    assert pydantic_ai.instrument() is True
    assert Agent.calls == 1 and Agent._instrument_default is True
    # already instrumented (for example by Logfire): left alone
    Agent._instrument_default = "logfire-settings"
    assert pydantic_ai.instrument() is True
    assert Agent.calls == 1 and Agent._instrument_default == "logfire-settings"


def _fake_openinference(monkeypatch):
    calls = []

    class Instrumentor:
        is_instrumented_by_opentelemetry = False

        def instrument(self, **kwargs):
            calls.append(kwargs)
            Instrumentor.is_instrumented_by_opentelemetry = True

    module = types.ModuleType("openinference.instrumentation.openai_agents")
    module.OpenAIAgentsInstrumentor = Instrumentor
    monkeypatch.setitem(sys.modules, "openinference", types.ModuleType("openinference"))
    monkeypatch.setitem(sys.modules, "openinference.instrumentation", types.ModuleType("openinference.instrumentation"))
    monkeypatch.setitem(sys.modules, "openinference.instrumentation.openai_agents", module)
    return calls


def test_openai_agents_keeps_openai_tracing(monkeypatch):
    calls = _fake_openinference(monkeypatch)
    monkeypatch.setattr(openai_agents, "_contrib_registered", lambda: False)
    assert openai_agents.instrument() is True
    assert calls == [{"exclusive_processor": False}]
    assert openai_agents.instrument() is True  # once only
    assert len(calls) == 1


def test_openai_agents_skips_when_contrib_bridge_is_on(monkeypatch):
    calls = _fake_openinference(monkeypatch)
    monkeypatch.setattr(openai_agents, "_contrib_registered", lambda: True)
    assert openai_agents.instrument() is False
    assert calls == []


def test_openai_agents_without_extra(monkeypatch):
    monkeypatch.setitem(sys.modules, "openinference.instrumentation.openai_agents", None)
    assert openai_agents.instrument() is False


# ------------------------------------------------------------ Claude Code environment


def test_claude_env_sets_logs_and_resource():
    env = {"OTEL_RESOURCE_ATTRIBUTES": "team=orders,foxtrail.step=kept"}
    changed = claude_env.apply(env, SETTINGS, REFS, autonomous=True)
    assert env["CLAUDE_CODE_ENABLE_TELEMETRY"] == "1"
    assert env["OTEL_LOGS_EXPORTER"] == "otlp"
    assert env["OTEL_EXPORTER_OTLP_LOGS_PROTOCOL"] == "http/protobuf"
    assert env["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"] == "https://foxtrail.example.com/api/otel/v1/logs"
    assert env["OTEL_EXPORTER_OTLP_LOGS_HEADERS"] == "Authorization=Bearer foxtrail_otel_abc"
    assert env["OTEL_METRICS_EXPORTER"] == "none"
    assert "OTEL_LOG_TOOL_DETAILS" not in env
    attrs = parse_resource_attributes(env["OTEL_RESOURCE_ATTRIBUTES"])
    assert attrs["team"] == "orders"
    assert attrs["foxtrail.step"] == "kept"  # already there: not changed
    assert attrs["foxtrail.agent"] == "orders-bot"
    assert attrs["foxtrail.autonomous"] == "true"
    assert attrs["vcs.repository.url.full"] == "https://github.com/acme/orders.git"
    assert attrs["vcs.ref.head.name"] == "feature/a,b=c"
    raw = env["OTEL_RESOURCE_ATTRIBUTES"]
    assert raw.count(",") == 5  # the branch's comma is percent-encoded
    assert "OTEL_RESOURCE_ATTRIBUTES" in changed


def test_claude_env_only_where_unset():
    env = {"OTEL_METRICS_EXPORTER": "otlp", "CLAUDE_CODE_ENABLE_TELEMETRY": "0"}
    claude_env.apply(env, SETTINGS, Refs(), autonomous=None)
    assert env["OTEL_METRICS_EXPORTER"] == "otlp"
    assert env["CLAUDE_CODE_ENABLE_TELEMETRY"] == "0"
    assert "OTEL_RESOURCE_ATTRIBUTES" in env  # agent and step


@pytest.mark.parametrize(
    "taken",
    [
        {"OTEL_LOGS_EXPORTER": "console"},
        {"OTEL_EXPORTER_OTLP_LOGS_ENDPOINT": "https://collector.example.com/v1/logs"},
        {"OTEL_EXPORTER_OTLP_HEADERS": "x-honeycomb-team=secret"},
    ],
)
def test_claude_env_leaves_team_logs_alone(taken):
    env = dict(taken)
    claude_env.apply(env, SETTINGS, REFS, autonomous=True)
    for key in ("OTEL_EXPORTER_OTLP_LOGS_HEADERS", "CLAUDE_CODE_ENABLE_TELEMETRY"):
        assert key not in env
    for key, value in taken.items():
        assert env[key] == value
    assert "foxtrail.agent=orders-bot" in env["OTEL_RESOURCE_ATTRIBUTES"]


def test_claude_env_twice_is_stable():
    env = {}
    claude_env.apply(env, SETTINGS, REFS, autonomous=True)
    first = dict(env)
    assert claude_env.apply(env, SETTINGS, REFS, autonomous=True) == []
    assert env == first


def test_claude_tool_details():
    settings = Settings(url="https://foxtrail.example.com", token="t", claude_tool_details=True)
    env = {}
    claude_env.apply(env, settings, Refs(), autonomous=None)
    assert env["OTEL_LOG_TOOL_DETAILS"] == "1"


def test_resource_values_are_percent_encoded():
    encoded = claude_env.encode_pairs([("vcs.repository.url.full", "https://github.com/acme/orders.git")])
    assert encoded == "vcs.repository.url.full=https%3A%2F%2Fgithub.com%2Facme%2Forders.git"
    assert unquote(encoded.split("=", 1)[1]) == "https://github.com/acme/orders.git"
