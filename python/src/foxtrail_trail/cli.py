"""`foxtrail-trail`: run, check, env.

    foxtrail-trail run [--agent NAME] [--step NAME] [--] <command...>
    foxtrail-trail check [--url URL] [--token TOKEN]
    foxtrail-trail env [--format bash|powershell|dockerfile|github-actions|kubernetes]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import uuid
from typing import Dict, List, Optional, Sequence, Tuple

from ._version import __version__
from .settings import Settings

BOOT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_boot")
PLACEHOLDER_URL = "https://foxtrail.example.com"
WATCH_SECONDS = 2.0

# Arguments with which `claude` picks, resumes or continues a session itself
# (`claude --help`, Claude Code 2.1).
SESSION_FLAGS = ("--session-id", "--resume", "-r", "--continue", "-c", "--from-pr", "--teleport", "--cloud")
INFO_FLAGS = ("-h", "--help", "-v", "--version")
CLAUDE_COMMANDS = frozenset(
    "accept-program agents attach auth auto-mode config doctor gateway import install logs mcp "
    "migrate-installer plugin plugins purge respawn rm setup-token stop kill ultrareview update upgrade".split()
)
PYTHON_NAME = re.compile(r"^(python|pythonw|pypy)(\d+(\.\d+)*)?(\.exe)?$|^py(\.exe)?$", re.IGNORECASE)
PYTHON_LAUNCHERS = ("uv", "uvx", "pipx")
UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def _out(text: str = "") -> None:
    sys.stdout.write(text + "\n")


def _err(text: str) -> None:
    sys.stderr.write(text + "\n")


# ---------------------------------------------------------------- run


def _base(cmd: str) -> str:
    base = os.path.basename(cmd).lower()
    for ext in (".exe", ".cmd", ".bat", ".ps1"):
        if base.endswith(ext):
            return base[: -len(ext)]
    return base


def is_claude(cmd: str) -> bool:
    return _base(cmd) == "claude"


def is_python(cmd: str) -> bool:
    base = os.path.basename(cmd)
    if PYTHON_NAME.match(base) or _base(cmd) in PYTHON_LAUNCHERS:
        return True
    path = shutil.which(cmd) or (cmd if os.path.isfile(cmd) else None)
    if not path:
        return False
    try:
        with open(path, "rb") as f:
            first = f.read(256).split(b"\n", 1)[0]
    except OSError:
        return False
    return first.startswith(b"#!") and b"python" in first


def claude_picks_session(args: Sequence[str]) -> bool:
    """Whether `claude` args already pick a session, or aren't a session."""
    if args and args[0] in CLAUDE_COMMANDS:
        return True
    for arg in args:
        if arg == "--":
            break
        name = arg.split("=", 1)[0]
        if name in SESSION_FLAGS or name in INFO_FLAGS:
            return True
        if re.match(r"^-[A-Za-z]{2,}$", arg) and ("c" in arg[1:] or "r" in arg[1:]):
            return True
    return False


def claude_session_id(args: Sequence[str]) -> Optional[str]:
    """The session id the args name, when the session keeps that id."""
    if "--fork-session" in args:
        return None
    for i, arg in enumerate(args):
        name, _, value = arg.partition("=")
        if name in ("--session-id", "--resume", "-r"):
            if not value and i + 1 < len(args):
                value = args[i + 1]
            if UUID_RE.match(value or ""):
                return value.lower()
    return None


def claude_is_print(args: Sequence[str]) -> bool:
    for arg in args:
        if arg in ("-p", "--print") or (re.match(r"^-[A-Za-z]{2,}$", arg) and "p" in arg[1:]):
            return True
    return False


def _python_path(env: Dict[str, str]) -> str:
    current = env.get("PYTHONPATH", "")
    parts = [p for p in current.split(os.pathsep) if p and os.path.abspath(p) != BOOT_DIR]
    return os.pathsep.join([BOOT_DIR] + parts)


class _Watch:
    """Reports a Claude Code session's head moves while the command runs."""

    def __init__(self, trail, session_id: str, path: str):
        self.trail = trail
        self.session_id = session_id
        self.path = path
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="foxtrail-trail-watch", daemon=True)

    def start(self) -> None:
        self.trail.watcher.begin(self.session_id, self.path)
        self._thread.start()

    def _loop(self) -> None:
        while not self._stop.wait(WATCH_SECONDS):
            try:
                self.trail.watcher.moved(self.session_id)
            except Exception:
                pass

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=5)
        try:
            self.trail.watcher.ended(self.session_id)
            self.trail.shutdown()
        except Exception:
            pass


def _run_child(cmd: List[str], env: Dict[str, str]) -> int:
    resolved = shutil.which(cmd[0], path=env.get("PATH")) or cmd[0]
    try:
        child = subprocess.Popen([resolved] + cmd[1:], env=env)
    except FileNotFoundError:
        _err(f"foxtrail-trail: command not found: {cmd[0]}")
        return 127
    except PermissionError:
        _err(f"foxtrail-trail: permission denied: {cmd[0]}")
        return 126
    previous = {}

    def forward(signum, _frame):
        try:
            child.send_signal(signum)
        except Exception:
            pass

    # The terminal sends Ctrl-C to the child too; the wrapper waits for it.
    for name in ("SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"):
        sig = getattr(signal, name, None)
        if sig is None:
            continue
        try:
            previous[sig] = signal.signal(sig, (lambda *_: None) if name == "SIGINT" else forward)
        except (ValueError, OSError):
            pass
    try:
        code = child.wait()
    finally:
        for sig, handler in previous.items():
            try:
                signal.signal(sig, handler)
            except (ValueError, OSError):
                pass
    return 128 - code if code < 0 else code


def run(cmd: List[str], agent: Optional[str] = None, step: Optional[str] = None) -> int:
    if not cmd:
        _err("foxtrail-trail run: give a command, for example: foxtrail-trail run python agent.py")
        return 2
    env = dict(os.environ)
    if agent:
        env["FOXTRAIL_AGENT"] = agent
    if step:
        env["FOXTRAIL_STEP"] = step
    settings = Settings.load(environ=env)
    if not settings.active:
        if not settings.disabled:
            _err(
                "foxtrail-trail: FOXTRAIL_URL and FOXTRAIL_TOKEN are not set, so agent runs are "
                "not sent to Foxtrail. Running the command as usual."
            )
        return _run_child(cmd, env)

    from . import vcs
    from .frameworks import claude_env

    watch = None
    if is_claude(cmd[0]):
        args = cmd[1:]
        session = claude_session_id(args)
        if not claude_picks_session(args):
            session = str(uuid.uuid4())
            cmd = [cmd[0], "--session-id", session] + args
        refs = vcs.reader(settings.repo_path).refs()
        claude_env.apply(env, settings, refs, claude_is_print(args))
        if session:
            from .runtime import Trail

            try:
                trail = Trail(settings)
                watch = _Watch(trail, session, settings.repo_path or os.getcwd())
                watch.start()
            except Exception:
                watch = None
    elif is_python(cmd[0]):
        env["PYTHONPATH"] = _python_path(env)
    else:
        refs = vcs.reader(settings.repo_path).refs()
        claude_env.apply(env, settings, refs, None)
    try:
        return _run_child(cmd, env)
    finally:
        if watch is not None:
            watch.stop()


# ---------------------------------------------------------------- check


def check(url: Optional[str] = None, token: Optional[str] = None, timeout: float = 10.0) -> int:
    settings = Settings.load(url=url, token=token)
    if not settings.url or not settings.token:
        missing = " and ".join(n for n, v in (("FOXTRAIL_URL", settings.url), ("FOXTRAIL_TOKEN", settings.token)) if not v)
        _out(f"Not configured: {missing} {'is' if ' and ' not in missing else 'are'} not set.")
        _out("Copy both from Foxtrail, Integrations > Agent telemetry.")
        return 2
    import time

    from opentelemetry.sdk.trace import ReadableSpan
    from opentelemetry.trace import SpanContext, SpanKind, TraceFlags

    from . import vcs
    from .exporter import FoxtrailExporter, Unreachable
    from .refs import _rng
    from .resource import Resources

    refs = vcs.reader(settings.repo_path).refs()
    now = time.time_ns()
    attrs: Dict[str, object] = {"foxtrail.check": True}
    if refs.head:
        attrs["vcs.ref.head.revision"] = refs.head
    span = ReadableSpan(
        name="foxtrail.check",
        context=SpanContext(_rng.getrandbits(128) or 1, _rng.getrandbits(64) or 1, False, TraceFlags(1)),
        resource=Resources(settings, refs).own,
        attributes=attrs,
        kind=SpanKind.INTERNAL,
        start_time=now,
        end_time=now,
    )
    exporter = FoxtrailExporter(settings.traces_endpoint, settings.token, timeout=timeout)
    _out(f"Sending a test record to {settings.traces_endpoint}")
    try:
        status, text = exporter.post(exporter.encode([span]))
    except Unreachable as exc:
        _out(f"Not reachable: no answer from {settings.url} ({exc}).")
        _out("Check FOXTRAIL_URL, and that this machine can reach it (proxy, firewall, VPN).")
        return 1
    finally:
        exporter.shutdown()
    message = _error_text(text)
    if 200 <= status < 300:
        _out("Reached and accepted: Foxtrail answered and took the token. Agent runs will arrive.")
        _out(f"Repository: {refs.repository_url or 'not found'}")
        _out(f"Branch:     {refs.branch or 'not found'}")
        _out(f"Commit:     {refs.head or 'not found'}")
        return 0
    if status == 401:
        _out("Wrong token (401): Foxtrail answered but did not accept FOXTRAIL_TOKEN.")
        _out("Copy the token again from Integrations > Agent telemetry, or create a new one there.")
        return 1
    if status == 404:
        if "switched off" in message.lower():
            _out("Agent telemetry is switched off in Foxtrail (404).")
            _out("Switch it on under Integrations > Agent telemetry, then run this again.")
        else:
            _out(f"Not found (404): {settings.url} answered, but not as Foxtrail's agent telemetry intake.")
            _out("Either agent telemetry is switched off in Foxtrail (Integrations > Agent telemetry),")
            _out(f"or FOXTRAIL_URL is not your Foxtrail address (for example {PLACEHOLDER_URL}).")
        return 1
    _out(f"Foxtrail answered {status}{': ' + message if message else ''}.")
    return 1


def _error_text(text: str) -> str:
    try:
        found = json.loads(text)
        if isinstance(found, dict) and isinstance(found.get("error"), str):
            return found["error"][:300]
    except ValueError:
        pass
    return (text or "").strip()[:300]


# ---------------------------------------------------------------- env

FORMATS = ("bash", "powershell", "dockerfile", "github-actions", "kubernetes")
TOKEN_REFS = {
    "bash": "${FOXTRAIL_TOKEN}",
    "powershell": "$env:FOXTRAIL_TOKEN",
    "dockerfile": "$FOXTRAIL_TOKEN",
    "github-actions": "${{ secrets.FOXTRAIL_TOKEN }}",
    "kubernetes": "$(FOXTRAIL_TOKEN)",
}
HEADERS = "OTEL_EXPORTER_OTLP_LOGS_HEADERS"


def env_variables(settings: Settings, fmt: str, autonomous: Optional[bool]) -> List[Tuple[str, str]]:
    from . import vcs
    from .frameworks import claude_env

    shown = Settings(
        url=settings.url or PLACEHOLDER_URL,
        token=TOKEN_REFS[fmt],
        agent=settings.agent,
        step=settings.step,
        claude_tool_details=settings.claude_tool_details,
    )
    out = list(claude_env.logs_variables(shown).items())
    refs = vcs.reader(settings.repo_path).refs()
    # The branch changes; the repository doesn't.
    pairs = claude_env.resource_pairs(shown, vcs.Refs(refs.repository_url), autonomous)
    if pairs:
        out.append(("OTEL_RESOURCE_ATTRIBUTES", claude_env.encode_pairs(pairs)))
    return out


def _yaml(value: str) -> str:
    return json.dumps(value)


def render_env(variables: List[Tuple[str, str]], fmt: str) -> str:
    lines: List[str] = []
    if fmt == "bash":
        lines.append("# Claude Code telemetry to Foxtrail. FOXTRAIL_TOKEN must be set in this shell.")
        for k, v in variables:
            value = f'"{v}"' if k == HEADERS else shlex.quote(v)
            lines.append(f"export {k}={value}")
    elif fmt == "powershell":
        lines.append("# Claude Code telemetry to Foxtrail. $env:FOXTRAIL_TOKEN must be set in this session.")
        for k, v in variables:
            value = f'"{v}"' if k == HEADERS else "'" + v.replace("'", "''") + "'"
            lines.append(f"$env:{k} = {value}")
    elif fmt == "dockerfile":
        lines.append("# Claude Code telemetry to Foxtrail.")
        for k, v in variables:
            if k != HEADERS:
                lines.append(f"ENV {k}={_yaml(v)}")
        header = dict(variables)[HEADERS]
        lines.append("# Pass the token when the container starts, not in the image:")
        lines.append(f'#   docker run -e {HEADERS}="{header}" ...')
    elif fmt == "github-actions":
        lines.append("# Claude Code telemetry to Foxtrail. Add FOXTRAIL_TOKEN as a repository secret.")
        lines.append("env:")
        for k, v in variables:
            lines.append(f"  {k}: {_yaml(v)}")
    elif fmt == "kubernetes":
        lines.append("# Claude Code telemetry to Foxtrail. The token comes from a Secret:")
        lines.append("#   kubectl create secret generic foxtrail --from-literal=token=<FOXTRAIL_TOKEN>")
        lines.append("env:")
        lines.append("  - name: FOXTRAIL_TOKEN")
        lines.append("    valueFrom:")
        lines.append("      secretKeyRef:")
        lines.append("        name: foxtrail")
        lines.append("        key: token")
        for k, v in variables:
            lines.append(f"  - name: {k}")
            lines.append(f"    value: {_yaml(v)}")
    return "\n".join(lines)


def env(fmt: str = "bash", autonomous: Optional[bool] = None) -> int:
    settings = Settings.load()
    if not settings.url:
        _err(f"foxtrail-trail: FOXTRAIL_URL is not set; {PLACEHOLDER_URL} is shown in its place.")
    _out(render_env(env_variables(settings, fmt, autonomous), fmt))
    return 0


# ---------------------------------------------------------------- main


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="foxtrail-trail",
        description="Send AI agent runs to Foxtrail. Settings: FOXTRAIL_URL and FOXTRAIL_TOKEN.",
    )
    parser.add_argument("--version", action="version", version=f"foxtrail-agent-trail {__version__}")
    sub = parser.add_subparsers(dest="command", metavar="{run,check,env}")
    p_run = sub.add_parser(
        "run",
        help="run a command with agent telemetry switched on",
        description="Run a command with agent telemetry switched on: Python programs call "
        "foxtrail_trail.start() at startup; `claude` gets Claude Code's telemetry settings and "
        "a session id, and the commits it makes are reported; any other command gets Claude "
        "Code's telemetry settings in its environment. The command's exit code is returned.",
    )
    p_run.add_argument("--agent", help="agent name (FOXTRAIL_AGENT)")
    p_run.add_argument("--step", help="step name (FOXTRAIL_STEP)")
    p_run.add_argument("cmd", nargs=argparse.REMAINDER, help="the command and its arguments")
    p_check = sub.add_parser("check", help="send a test record and say whether it arrived")
    p_check.add_argument("--url", help="Foxtrail address (default: FOXTRAIL_URL)")
    p_check.add_argument("--token", help="ingestion token (default: FOXTRAIL_TOKEN)")
    p_env = sub.add_parser("env", help="print the environment lines for Claude Code and claude -p")
    p_env.add_argument("--format", choices=FORMATS, default="bash")
    group = p_env.add_mutually_exclusive_group()
    group.add_argument("--autonomous", dest="autonomous", action="store_true", default=None,
                       help="mark the sessions as autonomous agent runs")
    group.add_argument("--assistant", dest="autonomous", action="store_false",
                       help="mark the sessions as an assistant a person drives")
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    args = _parser().parse_args(argv)
    if args.command == "run":
        cmd = list(args.cmd)
        if cmd and cmd[0] == "--":
            cmd = cmd[1:]
        return run(cmd, args.agent, args.step)
    if args.command == "check":
        return check(args.url, args.token)
    if args.command == "env":
        return env(args.format, args.autonomous)
    _parser().print_help()
    return 2


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
