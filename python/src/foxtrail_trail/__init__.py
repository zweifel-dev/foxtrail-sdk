"""Send agent runs to Foxtrail.

    import foxtrail_trail
    foxtrail_trail.start()   # reads FOXTRAIL_URL and FOXTRAIL_TOKEN

Only structural fields leave the process (see docs/what-is-sent.md):
prompts, outputs, tool arguments and results, and error messages never
do. `start()` never raises and never changes how the agent runs.
"""

from __future__ import annotations

from typing import Optional

from ._version import __version__
from .log import debug
from .processor import FoxtrailSpanProcessor

__all__ = ["start", "shutdown", "flush", "span_processor", "FoxtrailSpanProcessor", "__version__"]


def start(
    agent: Optional[str] = None,
    step: Optional[str] = None,
    autonomous: bool = True,
    url: Optional[str] = None,
    token: Optional[str] = None,
    repo_path: Optional[str] = None,
) -> bool:
    """Start sending this process's agent runs to Foxtrail.

    Arguments win over FOXTRAIL_AGENT, FOXTRAIL_STEP, FOXTRAIL_URL,
    FOXTRAIL_TOKEN and FOXTRAIL_REPO_PATH. `autonomous=False` marks runs as
    an assistant a person drives. Call it at the top of the program, before
    the first agent run. Calling it again does nothing. Returns whether runs
    are being sent; never raises.
    """
    try:
        from . import runtime

        return runtime.start(agent, step, autonomous, url, token, repo_path)
    except Exception as exc:
        debug("start failed: %s: %s", type(exc).__name__, exc)
        return False


def shutdown() -> None:
    """Send what is queued and stop. Runs by itself at exit."""
    try:
        from . import runtime

        runtime.shutdown()
    except Exception:
        pass


def flush(timeout_millis: int = 10000) -> bool:
    """Send what is queued now (for short-lived functions)."""
    try:
        from . import runtime

        return runtime.flush(timeout_millis)
    except Exception:
        return False


def span_processor() -> Optional[FoxtrailSpanProcessor]:
    """Foxtrail's span processor, after `start()`: add it to your own
    `TracerProvider` when the package could not (a provider that isn't the
    OpenTelemetry SDK's)."""
    try:
        from . import runtime

        return runtime.span_processor()
    except Exception:
        return None
