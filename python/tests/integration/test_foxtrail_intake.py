"""End to end with Foxtrail's own intake: each real framework's output, as the
package sends it, decoded by Foxtrail's `otlp.decode` and read by
`ingest.batch`. Needs a Foxtrail checkout with its virtualenv
(FOXTRAIL_REPO, default /home/claude/foxtrail); skips otherwise.

Checks per framework: every record accepted, one autonomous run named by
the package's agent setting, model calls with tokens, tool calls with one
failure, and head and branch refs so runs link to commits."""

import json
import os
import subprocess

import pytest
from conftest import make_repo
from test_frameworks_live import APPS, CASES, _python, _run

pytestmark = pytest.mark.integration

FOXTRAIL = os.environ.get("FOXTRAIL_REPO", "/home/claude/foxtrail")
FOXTRAIL_PY = os.path.join(FOXTRAIL, ".venv", "bin", "python")


def _intake(server, tmp_path):
    if not os.path.exists(FOXTRAIL_PY):
        pytest.skip("no Foxtrail checkout with a virtualenv")
    files = []
    for i, req in enumerate(server.requests):
        path = tmp_path / f"body-{i}.bin"
        path.write_bytes(req.body)
        files.append(str(path))
    script = os.path.join(os.path.dirname(__file__), "foxtrail_batch.py")
    out = subprocess.run([FOXTRAIL_PY, script, *files], capture_output=True, text=True,
                         cwd=FOXTRAIL, timeout=120)
    assert out.returncode == 0, out.stderr[-3000:]
    return json.loads(out.stdout)


@pytest.mark.parametrize("framework", sorted(CASES))
def test_framework_through_foxtrail(framework, server, tmp_path):
    venv, app, _marker, _values = CASES[framework]
    exe = _python(venv)
    repo = make_repo(tmp_path / "orders", branch="feature/orders-export")
    _run(exe, app, server, repo)
    seen = _intake(server, tmp_path)
    assert seen["rejected"] == 0, seen
    runs = [r for r in seen["runs"] if r["models"] or r["tools"]]
    assert runs, seen
    for run in runs:
        assert run["harness"] == "genai"
        assert run["autonomous"] is True
        assert run["agent"] == "orders-bot", run
        assert run["repository"] == "acme/orders"
        assert {"head", "branch"} <= set(run["refs"]), run
    models = [m for r in runs for m in r["models"]]
    tools = [t for r in runs for t in r["tools"]]
    assert models and all(m[1] > 0 for m in models), models
    assert tools and any(ok is False for _name, ok in tools), tools
    assert all(name for name, _ok in tools), tools


def test_claude_refs_through_foxtrail(server, tmp_path):
    """The Claude Agent SDK bridge's refs records land on the Claude session's run."""
    exe = _python("cas")
    repo = make_repo(tmp_path / "orders")
    _run(exe, "claude_sdk_app.py", server, repo, {"ACME_REPO": str(repo)})
    seen = _intake(server, tmp_path)
    assert seen["rejected"] == 0, seen
    claude = [r for r in seen["runs"] if r["harness"] == "claude_code"]
    assert len(claude) == 1, seen
    assert claude[0]["autonomous"] is True
    assert {"head", "branch"} <= set(claude[0]["refs"])
