"""The package's logger.

Quiet by default: only the one "not configured" warning is ever logged at
WARNING. `FOXTRAIL_DEBUG=1` adds a stderr handler at DEBUG so export
failures and skipped switches show.
"""

from __future__ import annotations

import logging
import sys

logger = logging.getLogger("foxtrail_trail")
_debug_on = False


def enable_debug() -> None:
    global _debug_on
    if _debug_on:
        return
    _debug_on = True
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(logging.Formatter("foxtrail-trail: %(levelname)s %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.DEBUG)


def debug_enabled() -> bool:
    return _debug_on


def debug(msg: str, *args: object) -> None:
    try:
        logger.debug(msg, *args)
    except Exception:  # pragma: no cover - logging must never raise into callers
        pass
