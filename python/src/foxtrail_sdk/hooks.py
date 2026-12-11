"""Run a function when a module is imported (or now, if it already is).

Framework switches use this so `start()` never imports a framework the
program doesn't use: the switch runs when the program imports it.
"""

from __future__ import annotations

import importlib.abc
import importlib.util
import sys
import threading
from typing import Callable, Dict, List

from .log import debug

_hooks: Dict[str, List[Callable]] = {}
_lock = threading.RLock()
_finder = None


def _run(name: str, module) -> None:
    with _lock:
        callbacks = _hooks.pop(name, [])
    for callback in callbacks:
        try:
            callback(module)
        except Exception as exc:
            debug("switch for %s skipped: %s: %s", name, type(exc).__name__, exc)


class _Loader(importlib.abc.Loader):
    def __init__(self, inner, name):
        self._inner = inner
        self._name = name

    def create_module(self, spec):
        create = getattr(self._inner, "create_module", None)
        return create(spec) if create else None

    def exec_module(self, module):
        self._inner.exec_module(module)
        _run(self._name, module)

    def __getattr__(self, attr):
        return getattr(self._inner, attr)


class _Finder(importlib.abc.MetaPathFinder):
    def __init__(self):
        self._busy = threading.local()

    def find_spec(self, fullname, path=None, target=None):
        with _lock:
            wanted = fullname in _hooks
        if not wanted or getattr(self._busy, "on", False):
            return None
        self._busy.on = True
        try:
            spec = importlib.util.find_spec(fullname)
        except Exception:
            return None
        finally:
            self._busy.on = False
        if spec is None or spec.loader is None or not hasattr(spec.loader, "exec_module"):
            return None
        spec.loader = _Loader(spec.loader, fullname)
        return spec


def when_imported(name: str, callback: Callable) -> None:
    """Call `callback(module)` once `name` is imported."""
    global _finder
    module = sys.modules.get(name)
    if module is not None:
        try:
            callback(module)
        except Exception as exc:
            debug("switch for %s skipped: %s: %s", name, type(exc).__name__, exc)
        return
    with _lock:
        _hooks.setdefault(name, []).append(callback)
        if _finder is None:
            _finder = _Finder()
            sys.meta_path.insert(0, _finder)


def installed(name: str) -> bool:
    """Whether a top-level package can be imported (without importing it)."""
    if name in sys.modules:
        return True
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return False
