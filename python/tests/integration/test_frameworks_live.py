"""Real agent frameworks, run from their own virtualenvs with `start()`
pointed at the local capture server. Each run uses a scripted model (no
model API, no network) and a failing tool. The captured OTLP bodies are
decoded and checked: no content anywhere, operation markers present, head
commit and branch on every span.

Virtualenvs, one per framework, live under FOXTRAIL_SURVEY_VENVS (strands,
lc, oai, maf, adk, pai, cas), each with its framework and this package installed
(`uv pip install --python <venv>/bin/python -e python/`). A test skips
when its virtualenv or the package in it is missing.
"""

import os
import subprocess

import pytest
from conftest import git, make_repo

pytestmark = pytest.mark.integration

VENVS = os.environ.get("FOXTRAIL_SURVEY_VENVS", "")
APPS = os.path.join(os.path.dirname(__file__), "apps")
SECRETS = ("SECRET-PROMPT", "SECRET-SYSTEM", "SECRET-RESULT", "SECRET-ANSWER", "SECRET-ERROR", "A-1001")
CONTENT_KEYS = {
    "gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions", "gen_ai.tool.call.arguments",
    "gen_ai.tool.call.result", "gen_ai.prompt", "gen_ai.completion", "input.value", "output.value",
    "gen_ai.tool.definitions", "pydantic_ai.all_messages", "final_result", "langsmith.metadata.usage_metadata",
}

CASES = {
    # framework: (venv, app, marker key, marker values that must appear)
    "strands": ("strands", "strands_app.py", "gen_ai.operation.name", {"invoke_agent", "chat", "execute_tool"}),
    "langgraph": ("lc", "langgraph_app.py", "langsmith.span.kind", {"chain", "llm", "tool"}),
    "openai_agents": ("oai", "openai_agents_app.py", "openinference.span.kind", {"AGENT", "LLM", "TOOL"}),
    "agent_framework": ("maf", "agent_framework_app.py", "gen_ai.operation.name", {"invoke_agent", "chat", "execute_tool"}),
    "google_adk": ("adk", "adk_app.py", "gen_ai.operation.name", {"invoke_agent", "generate_content", "execute_tool"}),
    "pydantic_ai": ("pai", "pydantic_ai_app.py", "gen_ai.operation.name", {"invoke_agent", "chat", "execute_tool"}),
}


def _python(venv):
    exe = os.path.join(VENVS, venv, "bin", "python")
    if not os.path.exists(exe):
        pytest.skip(f"virtualenv {venv} not found (set FOXTRAIL_SURVEY_VENVS)")
    found = subprocess.run([exe, "-c", "import foxtrail_sdk"], capture_output=True)
    if found.returncode != 0:
        pytest.skip(f"foxtrail-sdk is not installed in {venv}")
    return exe


def _run(exe, app, server, repo, extra=None):
    env = {k: v for k, v in os.environ.items() if not k.startswith(("FOXTRAIL_", "OTEL_", "LANGSMITH_", "LANGCHAIN_"))}
    # No OPENAI_API_KEY: the OpenAI Agents SDK's own trace upload (kept on by the package) then
    # has nothing to send with, so the test stays offline.
    env.pop("OPENAI_API_KEY", None)
    env.update({"FOXTRAIL_URL": server.url, "FOXTRAIL_TOKEN": "foxtrail_otel_test",
                "GIT_AUTHOR_NAME": "Acme Bot", "GIT_AUTHOR_EMAIL": "bot@example.com",
                "GIT_COMMITTER_NAME": "Acme Bot", "GIT_COMMITTER_EMAIL": "bot@example.com",
                "PYTHONDONTWRITEBYTECODE": "1"})
    env.pop("OPENAI_AGENTS_DISABLE_TRACING", None)
    env.update(extra or {})
    result = subprocess.run([exe, os.path.join(APPS, app)], cwd=str(repo), env=env, capture_output=True,
                            text=True, timeout=180)
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-4000:]
    return result


def _check_bodies(server):
    assert server.requests, "nothing was sent"
    for req in server.requests:
        assert req.path == "/api/otel/v1/traces"
        assert req.headers["Authorization"] == "Bearer foxtrail_otel_test"
        for secret in SECRETS:
            assert secret.encode() not in req.body, secret


@pytest.mark.parametrize("framework", sorted(CASES))
def test_framework(framework, server, tmp_path):
    venv, app, marker, values = CASES[framework]
    exe = _python(venv)
    repo = make_repo(tmp_path / "orders", branch="feature/orders-export")
    head = git(repo, "rev-parse", "HEAD")
    _run(exe, app, server, repo)
    _check_bodies(server)
    spans = server.spans()
    assert spans
    seen = set()
    for span in spans:
        assert not span.events and not span.links
        assert span.status_message == ""
        assert not CONTENT_KEYS & set(span.attrs), (span.name, CONTENT_KEYS & set(span.attrs))
        assert span.attrs["vcs.ref.head.revision"] == head
        assert span.attrs["vcs.ref.head.name"] == "feature/orders-export"
        assert span.resource["foxtrail.agent"] == "orders-bot"
        assert span.resource["foxtrail.autonomous"] is True
        assert span.resource["vcs.repository.url.full"] == "https://github.com/acme/orders.git"
        assert "host.name" not in span.resource
        if marker in span.attrs:
            seen.add(span.attrs[marker])
    assert values <= seen, (values, seen)
    # model calls carry tokens; tool calls carry their name; the failing tool is marked
    keys = set().union(*(s.attrs for s in spans))
    assert {"gen_ai.usage.input_tokens", "llm.token_count.prompt"} & keys
    assert {"gen_ai.tool.name", "tool.name"} & keys
    failed = [s for s in spans if s.status_code == 2]
    assert failed, "the failing tool shows as failed"
    if framework != "openai_agents":  # OpenAI's SDK records no exception class
        assert any(s.attrs.get("error.type") for s in failed), [s.attrs for s in failed]


def test_claude_agent_sdk(server, tmp_path):
    exe = _python("cas")
    repo = make_repo(tmp_path / "orders")
    start = git(repo, "rev-parse", "HEAD")
    result = _run(exe, "claude_sdk_app.py", server, repo, {"ACME_REPO": str(repo)})
    _check_bodies(server)
    head = git(repo, "rev-parse", "HEAD")
    assert head != start
    records = [s for s in server.spans() if s.name == "foxtrail.refs"]
    assert records
    assert {r.attrs["session.id"] for r in records} == {"11111111-2222-3333-4444-555555555555"}
    assert all(r.attrs["foxtrail.harness"] == "claude_code" for r in records)
    assert all(r.attrs["vcs.ref.head.revision"] == head for r in records)
    assert all(r.attrs["vcs.ref.head.name"] == "main" for r in records)
    out = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
    assert out["CLAUDE_CODE_ENABLE_TELEMETRY"] == "1"
    assert out["OTEL_LOGS_EXPORTER"] == "otlp"
    assert out["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"] == server.url + "/api/otel/v1/logs"
    assert "foxtrail.agent=orders-bot" in out["OTEL_RESOURCE_ATTRIBUTES"]


def test_langgraph_keeps_langsmith_when_in_use(server, tmp_path):
    """LangSmith already on: its settings stay and Foxtrail still gets the spans."""
    exe = _python("lc")
    repo = make_repo(tmp_path / "orders")
    # LangSmith on with a key; its own uploads fail quietly offline (unroutable endpoint)
    _run(exe, "langgraph_app.py", server, repo, {
        "LANGSMITH_TRACING": "true", "LANGSMITH_API_KEY": "lsv2_test",
        "LANGSMITH_ENDPOINT": "http://127.0.0.1:9",
    })
    _check_bodies(server)
    assert {"chain", "llm", "tool"} <= {s.attrs.get("langsmith.span.kind") for s in server.spans()}


def test_existing_provider_is_joined(server, tmp_path):
    """A team's own provider set before start() (as ADOT or a Datadog OTel setup does)."""
    exe = _python("strands")
    repo = make_repo(tmp_path / "orders")
    app = tmp_path / "team_app.py"
    app.write_text(
        "from opentelemetry import trace\n"
        "from opentelemetry.sdk.trace import TracerProvider\n"
        "from opentelemetry.sdk.trace.export import SimpleSpanProcessor\n"
        "from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter\n"
        "team = InMemorySpanExporter(); p = TracerProvider(); p.add_span_processor(SimpleSpanProcessor(team))\n"
        "trace.set_tracer_provider(p)\n"
        f"exec(open({os.path.join(APPS, 'strands_app.py')!r}).read())\n"
        "from foxtrail_sdk import runtime\n"
        "assert runtime.current().mode == 'attached'\n"
        "spans = team.get_finished_spans()\n"
        "assert any(e for s in spans for e in s.events), 'the team still gets everything'\n"
    )
    _run(exe, str(app), server, repo)
    _check_bodies(server)
    assert any(s.attrs.get("gen_ai.operation.name") == "invoke_agent" for s in server.spans())
