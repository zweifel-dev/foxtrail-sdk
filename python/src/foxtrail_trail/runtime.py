"""The running trail: settings, exporter, processor, refs watcher."""

from __future__ import annotations

import atexit
import threading
from typing import Optional

from . import provider as _provider
from . import vcs
from .exporter import FoxtrailExporter
from .log import debug, enable_debug, logger
from .processor import FoxtrailSpanProcessor
from .refs import Watcher
from .resource import Resources
from .settings import Settings


class Trail:
    def __init__(self, settings: Settings, schedule_delay_millis: Optional[int] = None):
        self.settings = settings
        self.reader = vcs.reader(settings.repo_path)
        self.resources = Resources(settings, self.reader.refs())
        self.exporter = FoxtrailExporter(settings.traces_endpoint, settings.token)
        kwargs = {} if schedule_delay_millis is None else {"schedule_delay_millis": schedule_delay_millis}
        self.processor = FoxtrailSpanProcessor(self.exporter, self.resources, self.reader.refs, **kwargs)
        self.watcher = Watcher(self.processor.send, self.resources.own, self._reader_for)
        self.mode: Optional[str] = None

    def _reader_for(self, path: Optional[str]):
        return vcs.reader(path or self.settings.repo_path)

    def flush(self, timeout_millis: int = 10000) -> bool:
        return self.processor.force_flush(timeout_millis)

    def shutdown(self) -> None:
        self.processor.shutdown()


_lock = threading.RLock()
_trail: Optional[Trail] = None
_warned = False
_atexit = False


def current() -> Optional[Trail]:
    return _trail


def _warn_once(message: str) -> None:
    global _warned
    if not _warned:
        _warned = True
        logger.warning(message)


def start(
    agent: Optional[str] = None,
    step: Optional[str] = None,
    autonomous: bool = True,
    url: Optional[str] = None,
    token: Optional[str] = None,
    repo_path: Optional[str] = None,
) -> bool:
    global _trail, _atexit
    with _lock:
        if _trail is not None:
            return True
        settings = Settings.load(agent, step, autonomous, url, token, repo_path)
        if settings.debug:
            enable_debug()
        if settings.disabled:
            debug("FOXTRAIL_DISABLED is set; nothing is sent")
            return False
        if not settings.configured:
            _warn_once(
                "foxtrail-trail: FOXTRAIL_URL and FOXTRAIL_TOKEN are not set, so agent runs "
                "are not sent to Foxtrail. The agent runs as usual."
            )
            return False
        trail = Trail(settings)
        trail.mode = _provider.attach(trail.processor, trail.resources)
        _trail = trail
        try:
            from . import frameworks

            frameworks.switch_on(trail)
        except Exception as exc:
            debug("framework switches skipped: %s: %s", type(exc).__name__, exc)
        if not _atexit:
            _atexit = True
            atexit.register(shutdown)
        debug(
            "sending agent runs to %s (agent=%s, step=%s, provider=%s)",
            settings.url, settings.agent, settings.step, trail.mode,
        )
        return True


def shutdown() -> None:
    """Send what is queued and stop. Safe to call more than once."""
    trail = _trail
    if trail is None:
        return
    try:
        trail.shutdown()
    except Exception as exc:
        debug("shutdown: %s", exc)


def flush(timeout_millis: int = 10000) -> bool:
    trail = _trail
    if trail is None:
        return True
    try:
        return trail.flush(timeout_millis)
    except Exception:
        return False


def span_processor() -> Optional[FoxtrailSpanProcessor]:
    trail = _trail
    return trail.processor if trail is not None else None


def _reset_for_tests() -> None:
    global _trail, _warned
    with _lock:
        if _trail is not None:
            try:
                _trail.shutdown()
            except Exception:
                pass
        _trail = None
        _warned = False
