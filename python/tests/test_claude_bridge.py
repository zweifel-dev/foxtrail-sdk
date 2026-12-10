"""Claude Agent SDK bridge with a stand-in SDK, and foxtrail.refs records."""

import os
import sys
from dataclasses import dataclass

import pytest
from conftest import commit, git
from helpers import HEAD1, HEAD2

import foxtrail_trail
from foxtrail_trail import runtime
from foxtrail_trail.frameworks.claude import Observer, patch
from foxtrail_trail.refs import NAME, Watcher, record
from foxtrail_trail.vcs import Refs

SID = "11111111-2222-3333-4444-555555555555"

FAKE_TYPES = '''
from dataclasses import dataclass, field

@dataclass
class SystemMessage:
    subtype: str
    data: dict

@dataclass
class AssistantMessage:
    content: list
    model: str
    session_id: str = None

@dataclass
class UserMessage:
    content: list

@dataclass
class ResultMessage:
    subtype: str
    session_id: str
    total_cost_usd: float = None
'''

FAKE_PARSER = '''
from ..types import SystemMessage, AssistantMessage, UserMessage, ResultMessage

def parse_message(data):
    t = data["type"]
    if t == "system":
        return SystemMessage(data["subtype"], data)
    if t == "assistant":
        return AssistantMessage([], data["message"]["model"], data.get("session_id"))
    if t == "user":
        return UserMessage([])
    if t == "result":
        return ResultMessage(data["subtype"], data["session_id"], data.get("total_cost_usd"))
    return None
'''

FAKE_INTERNAL_CLIENT = '''
from .message_parser import parse_message

def process(frames):
    return [parse_message(f) for f in frames]
'''

FAKE_CLIENT = '''
def receive(frames):
    from ._internal.message_parser import parse_message
    return [parse_message(f) for f in frames]
'''


def make_fake_sdk(root, with_parser=True):
    pkg = root / "claude_agent_sdk"
    (pkg / "_internal").mkdir(parents=True)
    (pkg / "__init__.py").write_text(
        "from .types import *\nfrom ._internal.client import process\nfrom .client import receive\n"
    )
    (pkg / "types.py").write_text(FAKE_TYPES)
    (pkg / "client.py").write_text(FAKE_CLIENT)
    (pkg / "_internal" / "__init__.py").write_text("")
    (pkg / "_internal" / "message_parser.py").write_text(FAKE_PARSER if with_parser else "X = 1\n")
    (pkg / "_internal" / "client.py").write_text(
        FAKE_INTERNAL_CLIENT if with_parser else "def process(frames):\n    return []\n"
    )


def frames(cwd):
    return [
        {"type": "system", "subtype": "init", "session_id": SID, "cwd": str(cwd), "model": "claude-sonnet-4-5"},
        {"type": "assistant", "session_id": SID, "message": {"model": "claude-sonnet-4-5"}},
        {"type": "user"},
    ]


@pytest.fixture
def fake_sdk(tmp_path, monkeypatch):
    root = tmp_path / "site"
    make_fake_sdk(root)
    monkeypatch.syspath_prepend(str(root))
    yield root
    for name in list(sys.modules):
        if name.startswith("claude_agent_sdk"):
            del sys.modules[name]


def test_bridge_sends_refs_when_head_moves_and_at_end(server, repo, fake_sdk, monkeypatch, tmp_path):
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    monkeypatch.chdir(elsewhere)  # the session's own folder comes from the init message
    assert foxtrail_trail.start(url=server.url, token="t", agent="orders-bot") is True
    # the CLI child's environment
    assert os.environ["CLAUDE_CODE_ENABLE_TELEMETRY"] == "1"
    assert os.environ["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"] == server.url + "/api/otel/v1/logs"
    assert os.environ["OTEL_EXPORTER_OTLP_LOGS_HEADERS"] == "Authorization=Bearer t"
    assert "foxtrail.agent=orders-bot" in os.environ["OTEL_RESOURCE_ATTRIBUTES"]

    import claude_agent_sdk

    start_head = git(repo, "rev-parse", "HEAD")
    claude_agent_sdk.process(frames(repo))  # query() path
    foxtrail_trail.flush()
    assert server.spans() == []  # nothing moved yet
    made = commit(repo)
    claude_agent_sdk.receive([{"type": "assistant", "session_id": SID, "message": {"model": "m"}}])  # client path
    git(repo, "checkout", "-q", "-b", "feature/orders-export")
    claude_agent_sdk.process([{"type": "result", "subtype": "success", "session_id": SID, "total_cost_usd": 0.01}])
    foxtrail_trail.flush()
    refs = [s for s in server.spans() if s.name == NAME]
    assert [(r.attrs["vcs.ref.head.revision"], r.attrs["vcs.ref.head.name"]) for r in refs] == [
        (made, "main"),
        (made, "feature/orders-export"),
    ]
    assert made != start_head
    for r in refs:
        assert r.attrs["session.id"] == SID
        assert r.attrs["foxtrail.harness"] == "claude_code"
        assert r.span.start_time_unix_nano == r.span.end_time_unix_nano > 0
        assert r.span.parent_span_id == b""
        assert r.resource["foxtrail.agent"] == "orders-bot"
    assert refs[0].span.trace_id != refs[1].span.trace_id


def test_refs_never_go_through_the_global_tracer(server, repo, fake_sdk, monkeypatch):
    from opentelemetry import trace
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import SimpleSpanProcessor
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

    team_exporter = InMemorySpanExporter()
    team = TracerProvider()
    team.add_span_processor(SimpleSpanProcessor(team_exporter))
    trace.set_tracer_provider(team)
    monkeypatch.chdir(repo)
    assert foxtrail_trail.start(url=server.url, token="t") is True
    import claude_agent_sdk

    claude_agent_sdk.process(frames(repo) + [{"type": "result", "subtype": "success", "session_id": SID}])
    foxtrail_trail.flush()
    assert [s.name for s in server.spans()] == [NAME]
    assert team_exporter.get_finished_spans() == ()


def test_bridge_off_when_sdk_internals_change(tmp_path, monkeypatch, server):
    root = tmp_path / "site2"
    make_fake_sdk(root, with_parser=False)
    monkeypatch.syspath_prepend(str(root))
    try:
        assert foxtrail_trail.start(url=server.url, token="t") is True
        import claude_agent_sdk

        assert claude_agent_sdk.process([]) == []
        assert patch(Observer(runtime.current().watcher)) is False
    finally:
        for name in list(sys.modules):
            if name.startswith("claude_agent_sdk"):
                del sys.modules[name]


def test_observer_errors_never_reach_the_sdk(fake_sdk):
    class Broken:
        def see(self, message):
            raise RuntimeError("observer bug")

    import claude_agent_sdk

    assert patch(Broken()) is True
    out = claude_agent_sdk.process(frames("/tmp"))
    assert type(out[0]).__name__ == "SystemMessage"
    assert patch(Broken()) is True  # already patched: not wrapped twice
    from claude_agent_sdk._internal import message_parser

    assert not hasattr(message_parser.parse_message.__wrapped__, "_foxtrail_observer")


# ------------------------------------------------------------ refs records


def test_record_shape():
    span = record(SID, Refs("https://github.com/acme/orders.git", "main", HEAD1), resource=None, at_ns=123)
    assert span.name == "foxtrail.refs"
    assert span.kind.name == "INTERNAL"
    assert span.start_time == span.end_time == 123
    assert span.parent is None
    assert span.context.trace_flags.sampled
    assert dict(span.attributes) == {
        "foxtrail.harness": "claude_code", "session.id": SID, "vcs.ref.head.revision": HEAD1,
        "vcs.ref.head.name": "main", "vcs.repository.url.full": "https://github.com/acme/orders.git",
    }


class _Reader:
    def __init__(self, refs):
        self.value = refs

    def refs(self):
        return self.value


def test_watcher_sends_only_on_change():
    sent = []
    reader = _Reader(Refs(None, "main", HEAD1))
    w = Watcher(sent.append, None, lambda path: reader)
    w.begin(SID)
    assert w.moved(SID) is False
    reader.value = Refs(None, "main", HEAD2)
    assert w.moved(SID) is True
    assert w.moved(SID) is False
    reader.value = Refs(None, "other", HEAD2)
    assert w.moved(SID) is True
    w.ended(SID)
    assert [(s.attributes["vcs.ref.head.revision"], s.attributes["vcs.ref.head.name"]) for s in sent] == [
        (HEAD2, "main"), (HEAD2, "other"), (HEAD2, "other")]
    w.moved("")
    w.ended("")
    assert len(sent) == 3


def test_watcher_unknown_session_and_no_repo():
    sent = []
    w = Watcher(sent.append, None, lambda path: _Reader(Refs()))
    assert w.moved("other") is False
    w.ended("other")
    assert sent == []


def test_observer_routes_messages():
    calls = []

    class W:
        def begin(self, sid, path=None):
            calls.append(("begin", sid, path))

        def moved(self, sid):
            calls.append(("moved", sid))

        def ended(self, sid):
            calls.append(("ended", sid))

    @dataclass
    class SystemMessage:
        subtype: str
        data: dict

    @dataclass
    class AssistantMessage:
        session_id: str

    @dataclass
    class StreamEvent:
        session_id: str

    @dataclass
    class UserMessage:
        uuid: str

    @dataclass
    class ResultMessage:
        session_id: str

    o = Observer(W())
    o.see(SystemMessage("init", {"session_id": SID, "cwd": "/work/orders"}))
    o.see(SystemMessage("compact_boundary", {"session_id": SID}))
    o.see(AssistantMessage(SID))
    o.see(StreamEvent(SID))
    o.see(UserMessage("u1"))
    o.see(ResultMessage(SID))
    assert calls == [("begin", SID, "/work/orders"), ("moved", SID), ("moved", SID), ("moved", SID), ("ended", SID)]


def test_bridge_not_set_up_without_sdk(server, monkeypatch):
    monkeypatch.setitem(sys.modules, "claude_agent_sdk", None)
    from foxtrail_trail import hooks

    monkeypatch.setattr(hooks, "installed", lambda name: False)
    assert foxtrail_trail.start(url=server.url, token="t") is True
    assert "CLAUDE_CODE_ENABLE_TELEMETRY" not in os.environ


