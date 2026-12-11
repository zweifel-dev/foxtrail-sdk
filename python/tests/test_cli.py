"""`foxtrail-sdk check`, `env` and `run`."""

import json
import os
import socket
import stat
import subprocess
import sys
import textwrap

import pytest
from conftest import git

from foxtrail_sdk import cli

UUID_LEN = 36


def _closed_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


# ---------------------------------------------------------------- check


def test_check_accepted(server, repo, monkeypatch, capsys):
    monkeypatch.chdir(repo)
    code = cli.main(["check", "--url", server.url, "--token", "foxtrail_otel_abc"])
    out = capsys.readouterr().out
    assert code == 0
    assert "Reached and accepted" in out
    assert "https://github.com/acme/orders.git" in out and "main" in out
    req = server.requests[0]
    assert req.path == "/api/otel/v1/traces"
    assert req.headers["Authorization"] == "Bearer foxtrail_otel_abc"
    assert req.headers["Content-Encoding"] == "gzip"
    [span] = server.spans()
    assert span.name == "foxtrail.check"
    assert span.attrs["foxtrail.check"] is True
    assert span.resource["telemetry.distro.name"] == "foxtrail-sdk"


def test_check_reads_environment(server, monkeypatch, capsys):
    monkeypatch.setenv("FOXTRAIL_URL", server.url + "/api/otel")
    monkeypatch.setenv("FOXTRAIL_TOKEN", "t")
    assert cli.main(["check"]) == 0
    assert server.requests[0].path == "/api/otel/v1/traces"


def test_check_wrong_token(server, capsys):
    server.status = 401
    server.reply = json.dumps({"error": "Send an ingestion token as a bearer token."}).encode()
    assert cli.main(["check", "--url", server.url, "--token", "bad"]) == 1
    out = capsys.readouterr().out
    assert "Wrong token (401)" in out


def test_check_switched_off(server, capsys):
    server.status = 404
    server.reply = json.dumps({"error": "Agent telemetry is switched off for this organization."}).encode()
    assert cli.main(["check", "--url", server.url, "--token", "t"]) == 1
    out = capsys.readouterr().out
    assert "switched off in Foxtrail (404)" in out
    assert "Integrations > Agent telemetry" in out


def test_check_404_without_foxtrail_answer(server, capsys):
    server.status = 404
    server.reply = b"Not Found"
    assert cli.main(["check", "--url", server.url, "--token", "t"]) == 1
    out = capsys.readouterr().out
    assert "Not found (404)" in out and "FOXTRAIL_URL" in out


def test_check_other_status(server, capsys):
    server.status = 413
    server.reply = json.dumps({"error": "The body is over 5 MB."}).encode()
    assert cli.main(["check", "--url", server.url, "--token", "t"]) == 1
    assert "Foxtrail answered 413: The body is over 5 MB." in capsys.readouterr().out


def test_check_unreachable(capsys):
    assert cli.main(["check", "--url", f"http://127.0.0.1:{_closed_port()}", "--token", "t"]) == 1
    out = capsys.readouterr().out
    assert "Not reachable" in out


def test_check_not_configured(capsys):
    assert cli.main(["check"]) == 2
    assert "FOXTRAIL_URL and FOXTRAIL_TOKEN are not set" in capsys.readouterr().out
    assert cli.main(["check", "--url", "https://foxtrail.example.com"]) == 2
    assert "FOXTRAIL_TOKEN is not set" in capsys.readouterr().out


# ---------------------------------------------------------------- env


@pytest.fixture
def env_settings(monkeypatch, repo):
    monkeypatch.chdir(repo)
    monkeypatch.setenv("FOXTRAIL_URL", "https://foxtrail.example.com")
    monkeypatch.setenv("FOXTRAIL_TOKEN", "foxtrail_otel_SECRET")
    monkeypatch.setenv("FOXTRAIL_AGENT", "release-notes")


@pytest.mark.parametrize("fmt", cli.FORMATS)
def test_env_formats_never_print_the_token(env_settings, capsys, fmt):
    assert cli.main(["env", "--format", fmt]) == 0
    out = capsys.readouterr().out
    assert "SECRET" not in out
    assert "https://foxtrail.example.com/api/otel/v1/logs" in out
    assert "CLAUDE_CODE_ENABLE_TELEMETRY" in out
    assert "foxtrail.agent=release-notes" in out
    assert "vcs.repository.url.full=https%3A%2F%2Fgithub.com%2Facme%2Forders.git" in out
    assert "vcs.ref.head.name" not in out  # the branch changes: not pinned
    assert cli.TOKEN_REFS[fmt] in out


@pytest.mark.skipif(os.name == "nt", reason="runs the bash format in bash")
def test_env_bash_runs(env_settings, capsys):
    cli.main(["env", "--autonomous"])
    script = capsys.readouterr().out
    result = subprocess.run(
        ["bash", "-c", script + "\nenv"], capture_output=True, text=True,
        env={"PATH": os.environ["PATH"], "FOXTRAIL_TOKEN": "tok"},
    )
    lines = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
    assert lines["OTEL_EXPORTER_OTLP_LOGS_HEADERS"] == "Authorization=Bearer tok"
    assert lines["OTEL_LOGS_EXPORTER"] == "otlp"
    assert lines["OTEL_METRICS_EXPORTER"] == "none"
    assert "foxtrail.autonomous=true" in lines["OTEL_RESOURCE_ATTRIBUTES"]


def test_env_github_actions_and_kubernetes_shapes(env_settings, capsys):
    cli.main(["env", "--format", "github-actions"])
    out = capsys.readouterr().out
    assert out.splitlines()[1] == "env:"
    assert '  OTEL_EXPORTER_OTLP_LOGS_HEADERS: "Authorization=Bearer ${{ secrets.FOXTRAIL_TOKEN }}"' in out
    cli.main(["env", "--format", "kubernetes", "--assistant"])
    out = capsys.readouterr().out
    assert "secretKeyRef:" in out and '"Authorization=Bearer $(FOXTRAIL_TOKEN)"' in out
    assert "foxtrail.autonomous=false" in out


def test_env_dockerfile_keeps_token_out_of_the_image(env_settings, capsys):
    cli.main(["env", "--format", "dockerfile"])
    out = capsys.readouterr().out
    env_lines = [line for line in out.splitlines() if line.startswith("ENV ")]
    assert not any("HEADERS" in line for line in env_lines)
    assert "docker run -e OTEL_EXPORTER_OTLP_LOGS_HEADERS" in out


def test_env_without_url(capsys):
    assert cli.main(["env"]) == 0
    captured = capsys.readouterr()
    assert "FOXTRAIL_URL is not set" in captured.err
    assert cli.PLACEHOLDER_URL in captured.out


def test_tool_details(env_settings, monkeypatch, capsys):
    monkeypatch.setenv("FOXTRAIL_CLAUDE_TOOL_DETAILS", "1")
    cli.main(["env"])
    assert "export OTEL_LOG_TOOL_DETAILS=1" in capsys.readouterr().out


# ---------------------------------------------------------------- run: argument rules


@pytest.mark.parametrize(
    "args, picks",
    [
        (["-p", "summarize the orders"], False),
        ([], False),
        (["--model", "sonnet", "-p", "x"], False),
        (["--session-id", "11111111-2222-3333-4444-555555555555"], True),
        (["--session-id=11111111-2222-3333-4444-555555555555", "-p", "x"], True),
        (["--resume"], True),
        (["-r", "abc"], True),
        (["--continue", "-p", "x"], True),
        (["-c"], True),
        (["-pc", "x"], True),
        (["--from-pr", "12"], True),
        (["--teleport"], True),
        (["--help"], True),
        (["--version"], True),
        (["mcp", "list"], True),
        (["doctor"], True),
        (["-p", "--", "--resume is just text"], False),
    ],
)
def test_claude_session_rules(args, picks):
    assert cli.claude_picks_session(args) is picks


def test_claude_session_id_from_args():
    sid = "11111111-2222-3333-4444-555555555555"
    assert cli.claude_session_id(["--session-id", sid]) == sid
    assert cli.claude_session_id(["--resume=" + sid.upper()]) == sid
    assert cli.claude_session_id(["-r", sid, "--fork-session"]) is None
    assert cli.claude_session_id(["--resume", "my-session-name"]) is None
    assert cli.claude_session_id(["-c"]) is None


def test_command_kinds(tmp_path):
    assert cli.is_claude("claude") and cli.is_claude("/usr/local/bin/claude") and cli.is_claude("claude.cmd")
    assert not cli.is_claude("claude-helper")
    for name in ("python", "python3", "python3.12", "/usr/bin/python3", "pypy3", "py", "uv", "python.exe"):
        assert cli.is_python(name), name
    script = tmp_path / "orders-agent"
    script.write_text("#!/usr/bin/env python3\nprint(1)\n")
    assert cli.is_python(str(script))
    shell = tmp_path / "orders.sh"
    shell.write_text("#!/bin/sh\necho 1\n")
    assert not cli.is_python(str(shell))
    assert not cli.is_python("node")
    assert cli.claude_is_print(["-p", "x"]) and cli.claude_is_print(["--print"]) and not cli.claude_is_print(["x"])


# ---------------------------------------------------------------- run: processes


def _run(*args, env=None, cwd=None):
    full = dict(os.environ)
    full.update(env or {})
    return subprocess.run([sys.executable, "-m", "foxtrail_sdk.cli", "run", *args],
                          capture_output=True, text=True, env=full, cwd=cwd, timeout=60)


CHILD = textwrap.dedent(
    """
    import sys
    from opentelemetry import trace
    from foxtrail_sdk import runtime
    assert runtime.current() is not None, "start() ran before the program"
    with trace.get_tracer("orders").start_as_current_span(
            "invoke_agent orders_agent",
            attributes={"gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "orders_agent",
                        "gen_ai.input.messages": "secret prompt"}):
        pass
    sys.exit(3)
    """
)


def test_run_python_starts_the_trail(server, repo):
    result = _run("--agent", "orders-bot", sys.executable, "-c", CHILD,
                  env={"FOXTRAIL_URL": server.url, "FOXTRAIL_TOKEN": "t"}, cwd=str(repo))
    assert result.returncode == 3, result.stderr
    [span] = server.spans()
    assert span.name == "invoke_agent orders_agent"
    assert "gen_ai.input.messages" not in span.attrs
    assert span.resource["foxtrail.agent"] == "orders-bot"
    assert span.attrs["vcs.ref.head.name"] == "main"


def test_run_chains_an_existing_sitecustomize(server, tmp_path):
    other = tmp_path / "other"
    other.mkdir()
    (other / "sitecustomize.py").write_text("import os\nos.environ['ACME_SITE'] = 'ran'\n")
    code = "import os, sys; from foxtrail_sdk import runtime; " \
           "sys.exit(0 if os.environ.get('ACME_SITE') == 'ran' and runtime.current() else 9)"
    result = _run(sys.executable, "-c", code,
                  env={"FOXTRAIL_URL": server.url, "FOXTRAIL_TOKEN": "t", "PYTHONPATH": str(other)})
    assert result.returncode == 0, result.stderr


def test_run_exit_code_and_not_configured():
    env = {"FOXTRAIL_URL": "", "FOXTRAIL_TOKEN": ""}
    result = _run(sys.executable, "-c", "import sys; sys.exit(5)", env=env)
    assert result.returncode == 5
    assert "not sent to Foxtrail" in result.stderr


def test_run_command_not_found(server):
    result = _run("acme-no-such-command", env={"FOXTRAIL_URL": server.url, "FOXTRAIL_TOKEN": "t"})
    assert result.returncode == 127


@pytest.mark.skipif(os.name == "nt", reason="POSIX signals: Windows has no SIGTERM exit status")
def test_run_signal_exit_code(server):
    code = "import os, signal; os.kill(os.getpid(), signal.SIGTERM)"
    result = _run(sys.executable, "-c", code, env={"FOXTRAIL_URL": server.url, "FOXTRAIL_TOKEN": "t"})
    assert result.returncode == 128 + 15


def test_run_other_command_gets_claude_env(server, tmp_path):
    # `git` is not Python, so it gets the environment only (no start-up hook on PYTHONPATH)
    out = tmp_path / "env.txt"
    result = _run("git", "-c", "alias.envdump=!" + sys.executable.replace("\\", "/") + " -c \"import os; "
                  "print(os.environ.get('CLAUDE_CODE_ENABLE_TELEMETRY'), os.environ.get('OTEL_EXPORTER_OTLP_LOGS_ENDPOINT')); "
                  "print(os.environ.get('PYTHONPATH') or 'none')\"", "envdump",
                  env={"FOXTRAIL_URL": server.url, "FOXTRAIL_TOKEN": "t", "PYTHONPATH": ""})
    first, second = result.stdout.splitlines()
    assert first == f"1 {server.url}/api/otel/v1/logs"
    assert second == "none"


# A stand-in for `claude`, in Python so it runs the same on every system: it
# records its arguments and environment, commits, then switches branch.
FAKE_CLAUDE = textwrap.dedent(
    """
    import os, subprocess, sys, time
    out = os.environ["ACME_OUT"]
    with open(os.path.join(out, "argv"), "w") as f:
        f.write("\\n".join(sys.argv[1:]) + "\\n")
    with open(os.path.join(out, "env"), "w") as f:
        f.write("\\n".join(f"{k}={v}" for k, v in os.environ.items()) + "\\n")
    os.chdir(os.environ["ACME_REPO"])
    with open("change.txt", "a") as f:
        f.write("change\\n")
    subprocess.run(["git", "add", "change.txt"], check=True)
    subprocess.run(["git", "commit", "-q", "-m", "agent change"], check=True)
    time.sleep(0.6)
    subprocess.run(["git", "checkout", "-q", "-b", "feature/orders-export"], check=True)
    time.sleep(0.6)
    sys.exit(7)
    """
)


@pytest.fixture
def fake_claude(tmp_path, monkeypatch, repo):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    script = bin_dir / "fake_claude.py"
    script.write_text(FAKE_CLAUDE)
    if os.name == "nt":
        # Found before any real claude on PATH (PATHEXT has .CMD)
        (bin_dir / "claude.cmd").write_text(f'@"{sys.executable}" "%~dp0fake_claude.py" %*\r\n')
    else:
        exe = bin_dir / "claude"
        exe.write_text(f"#!{sys.executable}\n" + FAKE_CLAUDE)
        exe.chmod(exe.stat().st_mode | stat.S_IEXEC)
    out = tmp_path / "out"
    out.mkdir()
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("ACME_OUT", str(out))
    monkeypatch.setenv("ACME_REPO", str(repo))
    for k, v in {"GIT_AUTHOR_NAME": "Acme Bot", "GIT_AUTHOR_EMAIL": "bot@example.com",
                 "GIT_COMMITTER_NAME": "Acme Bot", "GIT_COMMITTER_EMAIL": "bot@example.com"}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.chdir(repo)
    monkeypatch.setattr(cli, "WATCH_SECONDS", 0.1)
    return out


def test_run_claude(server, fake_claude, repo, monkeypatch):
    monkeypatch.setenv("FOXTRAIL_URL", server.url)
    monkeypatch.setenv("FOXTRAIL_TOKEN", "t")
    start = git(repo, "rev-parse", "HEAD")
    code = cli.main(["run", "--agent", "release-notes", "claude", "-p", "update the changelog"])
    assert code == 7
    argv = (fake_claude / "argv").read_text().splitlines()
    assert argv[0] == "--session-id" and len(argv[1]) == UUID_LEN
    assert argv[2:] == ["-p", "update the changelog"]
    child_env = dict(line.split("=", 1) for line in (fake_claude / "env").read_text().splitlines() if "=" in line)
    assert child_env["CLAUDE_CODE_ENABLE_TELEMETRY"] == "1"
    assert child_env["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"] == server.url + "/api/otel/v1/logs"
    assert child_env["OTEL_EXPORTER_OTLP_LOGS_HEADERS"] == "Authorization=Bearer t"
    attrs = child_env["OTEL_RESOURCE_ATTRIBUTES"]
    assert "foxtrail.autonomous=true" in attrs and "foxtrail.agent=release-notes" in attrs
    assert "vcs.ref.head.name=main" in attrs
    made = git(repo, "rev-parse", "HEAD")
    assert made != start
    records = [s for s in server.spans() if s.name == "foxtrail.refs"]
    assert records, "refs records sent"
    assert all(r.attrs["session.id"] == argv[1] for r in records)
    assert all(r.attrs["foxtrail.harness"] == "claude_code" for r in records)
    assert (made, "main") in [(r.attrs["vcs.ref.head.revision"], r.attrs["vcs.ref.head.name"]) for r in records]
    last = records[-1]
    assert (last.attrs["vcs.ref.head.revision"], last.attrs["vcs.ref.head.name"]) == (made, "feature/orders-export")


def test_run_claude_resume_keeps_its_session(server, fake_claude, monkeypatch):
    monkeypatch.setenv("FOXTRAIL_URL", server.url)
    monkeypatch.setenv("FOXTRAIL_TOKEN", "t")
    sid = "11111111-2222-3333-4444-555555555555"
    assert cli.main(["run", "claude", "--resume", sid]) == 7
    argv = (fake_claude / "argv").read_text().splitlines()
    assert argv == ["--resume", sid]
    child_env = (fake_claude / "env").read_text()
    assert "foxtrail.autonomous=false" in child_env  # interactive: a person drives it
    records = [s for s in server.spans() if s.name == "foxtrail.refs"]
    assert records and all(r.attrs["session.id"] == sid for r in records)


def test_run_claude_continue_sends_no_records(server, fake_claude, monkeypatch):
    monkeypatch.setenv("FOXTRAIL_URL", server.url)
    monkeypatch.setenv("FOXTRAIL_TOKEN", "t")
    assert cli.main(["run", "claude", "-c"]) == 7
    assert (fake_claude / "argv").read_text().splitlines() == ["-c"]
    assert server.spans() == []


def test_run_claude_not_configured_runs_unchanged(fake_claude, capsys):
    assert cli.main(["run", "claude", "-p", "x"]) == 7
    assert (fake_claude / "argv").read_text().splitlines() == ["-p", "x"]
    assert "CLAUDE_CODE_ENABLE_TELEMETRY" not in (fake_claude / "env").read_text()


def test_run_without_command(capsys):
    assert cli.main(["run"]) == 2


def test_version(capsys):
    with pytest.raises(SystemExit):
        cli.main(["--version"])
    assert "foxtrail-sdk" in capsys.readouterr().out
