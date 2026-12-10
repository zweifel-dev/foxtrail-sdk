"""Shared fixtures: a local OTLP capture server, OpenTelemetry global reset,
and temporary git repositories. No test reaches the network."""

from __future__ import annotations

import gzip
import json
import os
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import List, Optional

import pytest
from opentelemetry import trace
from opentelemetry.proto.collector.trace.v1 import trace_service_pb2

FOXTRAIL_VARS = (
    "FOXTRAIL_URL", "FOXTRAIL_TOKEN", "FOXTRAIL_AGENT", "FOXTRAIL_STEP", "FOXTRAIL_REPO_PATH",
    "FOXTRAIL_DISABLED", "FOXTRAIL_DEBUG", "FOXTRAIL_CLAUDE_TOOL_DETAILS",
)
CI_VARS = (
    "GITHUB_ACTIONS", "GITLAB_CI", "TF_BUILD", "BITBUCKET_BUILD_NUMBER", "BITBUCKET_COMMIT",
    "JENKINS_URL", "JENKINS_HOME", "CIRCLECI", "BUILDKITE", "GIT_DIR",
)
OTHER_VARS = (
    "OTEL_SERVICE_NAME", "OTEL_RESOURCE_ATTRIBUTES", "OTEL_LOGS_EXPORTER", "OTEL_METRICS_EXPORTER",
    "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", "OTEL_EXPORTER_OTLP_LOGS_HEADERS", "OTEL_EXPORTER_OTLP_HEADERS",
    "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL", "CLAUDE_CODE_ENABLE_TELEMETRY", "OTEL_LOG_TOOL_DETAILS",
    "LANGSMITH_TRACING", "LANGCHAIN_TRACING_V2", "LANGCHAIN_TRACING", "LANGSMITH_OTEL_ENABLED",
    "LANGSMITH_OTEL_ONLY", "LANGSMITH_TRACING_MODE", "LANGSMITH_API_KEY", "LANGCHAIN_API_KEY",
)


class Captured:
    def __init__(self, path, headers, raw):
        self.path = path
        self.headers = headers
        self.raw = raw
        self.body = gzip.decompress(raw) if headers.get("Content-Encoding") == "gzip" else raw

    def traces(self):
        msg = trace_service_pb2.ExportTraceServiceRequest()
        msg.ParseFromString(self.body)
        return msg


class CaptureServer:
    """Answers OTLP posts with `status` (and `reply`), keeping each request."""

    def __init__(self):
        self.requests: List[Captured] = []
        self.status = 200
        self.reply = b""
        self._event = threading.Event()
        server = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length)
                server.requests.append(Captured(self.path, dict(self.headers), raw))
                self.send_response(server.status)
                body = server.reply
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                server._event.set()

            def log_message(self, *args):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def spans(self):
        out = []
        for req in self.requests:
            if req.path.endswith("/v1/traces"):
                for rs in req.traces().resource_spans:
                    resource = {kv.key: _value(kv.value) for kv in rs.resource.attributes}
                    for ss in rs.scope_spans:
                        for s in ss.spans:
                            out.append(SpanView(s, resource, ss.scope.name))
        return out

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def _value(v):
    which = v.WhichOneof("value")
    if which is None:
        return None
    if which == "array_value":
        return [_value(x) for x in v.array_value.values]
    if which == "kvlist_value":
        return {kv.key: _value(kv.value) for kv in v.kvlist_value.values}
    return getattr(v, which)


class SpanView:
    def __init__(self, span, resource, scope):
        self.span = span
        self.name = span.name
        self.resource = resource
        self.scope = scope
        self.attrs = {kv.key: _value(kv.value) for kv in span.attributes}
        self.status_code = span.status.code
        self.status_message = span.status.message
        self.events = list(span.events)
        self.links = list(span.links)


def decode_spans(body: bytes):
    """Spans from an ExportTraceServiceRequest body (protobuf, maybe gzip)."""
    if body[:2] == b"\x1f\x8b":
        body = gzip.decompress(body)
    msg = trace_service_pb2.ExportTraceServiceRequest()
    msg.ParseFromString(body)
    out = []
    for rs in msg.resource_spans:
        resource = {kv.key: _value(kv.value) for kv in rs.resource.attributes}
        for ss in rs.scope_spans:
            for s in ss.spans:
                out.append(SpanView(s, resource, ss.scope.name))
    return out


@pytest.fixture
def server():
    s = CaptureServer()
    yield s
    s.close()


def reset_otel_globals():
    from opentelemetry.util._once import Once

    from foxtrail_trail import provider

    current = trace._TRACER_PROVIDER
    if current is not None and hasattr(current, "shutdown"):
        try:
            current.shutdown()
        except Exception:
            pass
    trace._TRACER_PROVIDER = None
    trace._TRACER_PROVIDER_SET_ONCE = Once()
    if provider._original_set is not None:
        trace.set_tracer_provider = provider._original_set
        provider._original_set = None
    provider._own = None


@pytest.fixture(autouse=True)
def clean_state(monkeypatch, tmp_path):
    """Each test starts with no provider, no trail and a clean environment
    (the variables start() may set are removed before and after)."""
    for name in FOXTRAIL_VARS + CI_VARS + OTHER_VARS:
        monkeypatch.delenv(name, raising=False)
    from foxtrail_trail import runtime, vcs

    runtime._reset_for_tests()
    reset_otel_globals()
    vcs._readers.clear()
    yield
    runtime._reset_for_tests()
    reset_otel_globals()
    vcs._readers.clear()
    for name in OTHER_VARS:
        os.environ.pop(name, None)


def git(cwd, *args, env=None) -> str:
    full = dict(os.environ)
    full.update({
        "GIT_AUTHOR_NAME": "Acme Bot", "GIT_AUTHOR_EMAIL": "bot@example.com",
        "GIT_COMMITTER_NAME": "Acme Bot", "GIT_COMMITTER_EMAIL": "bot@example.com",
        "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
    })
    full.pop("GIT_DIR", None)
    full.update(env or {})
    return subprocess.run(
        ["git", *args], cwd=str(cwd), env=full, check=True, capture_output=True, text=True
    ).stdout.strip()


def make_repo(path, branch: str = "main", remote: Optional[str] = "https://github.com/acme/orders.git"):
    path.mkdir(parents=True, exist_ok=True)
    git(path, "init", "-q", "-b", branch)
    if remote:
        git(path, "remote", "add", "origin", remote)
    (path / "README.md").write_text("orders\n")
    git(path, "add", "README.md")
    git(path, "commit", "-q", "-m", "first")
    return path


def commit(path, name: str = "change.txt") -> str:
    f = path / name
    f.write_text((f.read_text() if f.exists() else "") + "x\n")
    git(path, "add", name)
    git(path, "commit", "-q", "-m", f"edit {name}")
    return git(path, "rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path):
    return make_repo(tmp_path / "orders")


def json_dump(obj) -> str:
    return json.dumps(obj, sort_keys=True)
