"""Claude Agent SDK bridge.

1. Environment: the SDK starts the Claude Code CLI as a child process and
   passes `os.environ` on, so the CLI's telemetry is switched on there
   (claude_env.py), only where not already set.
2. Commits: an observer on the SDK's message parser
   (`claude_agent_sdk._internal.message_parser.parse_message`, and the
   copies `_internal.client` and `query` import by name) sees every message
   of `query()` and `ClaudeSDKClient`. It learns each session id and folder
   from the `init` message, sends a `foxtrail.refs` record when the
   checkout's head or branch moves, and one when a `ResultMessage` ends a
   turn.

The patch is guarded: if the SDK's internals change, the bridge switches
itself off and the agent runs as before.
"""

from __future__ import annotations

import functools
import importlib
import os
import sys
from .. import hooks
from ..log import debug
from ..refs import Watcher
from . import claude_env

PARSER = "claude_agent_sdk._internal.message_parser"
USERS = ("claude_agent_sdk._internal.client", "claude_agent_sdk._internal.query", "claude_agent_sdk.client")
MARK = "_foxtrail_observer"


class Observer:
    def __init__(self, watcher: Watcher):
        self.watcher = watcher

    def see(self, message) -> None:
        kind = type(message).__name__
        if kind == "SystemMessage":
            data = getattr(message, "data", None) or {}
            sid = data.get("session_id") if isinstance(data, dict) else None
            if sid and getattr(message, "subtype", None) == "init":
                cwd = data.get("cwd")
                self.watcher.begin(str(sid), cwd if isinstance(cwd, str) and cwd else None)
            elif sid:
                self.watcher.moved(str(sid))
            return
        sid = getattr(message, "session_id", None)
        if not sid:
            return
        if kind == "ResultMessage":
            self.watcher.ended(str(sid))
        else:
            self.watcher.moved(str(sid))


def patch(observer: Observer) -> bool:
    """Wrap the SDK's message parser. Returns whether the bridge is on."""
    try:
        parser = importlib.import_module(PARSER)
    except Exception as exc:
        debug("Claude Agent SDK: message parser not found (%s); commit records off", exc)
        return False
    original = getattr(parser, "parse_message", None)
    if not callable(original):
        debug("Claude Agent SDK: parse_message not found; commit records off")
        return False
    if getattr(original, MARK, False):
        return True

    @functools.wraps(original)
    def parse_message(*args, **kwargs):
        message = original(*args, **kwargs)
        try:
            if message is not None:
                observer.see(message)
        except Exception as exc:
            debug("Claude Agent SDK observer: %s", exc)
        return message

    setattr(parse_message, MARK, True)
    parser.parse_message = parse_message
    for name in USERS:
        module = sys.modules.get(name)
        if module is not None and getattr(module, "parse_message", None) is original:
            module.parse_message = parse_message
    return True


def setup(trail) -> bool:
    """Switch the bridge on when the Claude Agent SDK is installed."""
    if not hooks.installed("claude_agent_sdk"):
        return False
    settings = trail.settings
    claude_env.apply(os.environ, settings, trail.reader.refs(), settings.autonomous)
    observer = Observer(trail.watcher)
    hooks.when_imported("claude_agent_sdk", lambda _m: patch(observer))
    return True

