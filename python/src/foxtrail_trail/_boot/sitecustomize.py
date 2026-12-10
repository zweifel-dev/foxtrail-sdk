"""Started by `foxtrail-trail run python ...` through PYTHONPATH.

First runs the `sitecustomize` this file hides (a distribution's own, or
OpenTelemetry auto-instrumentation's), so the team's setup comes first;
then calls `foxtrail_trail.start()`. Never stops the program.
"""

import os
import sys

_here = os.path.dirname(os.path.abspath(__file__))


def _chain():
    import importlib

    sys.path[:] = [p for p in sys.path if os.path.abspath(p or os.curdir) != _here]
    ours = sys.modules.pop("sitecustomize", None)
    try:
        importlib.import_module("sitecustomize")
    except ImportError as exc:
        if getattr(exc, "name", None) != "sitecustomize":
            _report()
        sys.modules["sitecustomize"] = ours
    except Exception:
        _report()
        sys.modules["sitecustomize"] = ours


def _report():
    import traceback

    sys.stderr.write("Error in sitecustomize; set PYTHONVERBOSE for traceback:\n")
    traceback.print_exc()


def _start():
    try:
        import foxtrail_trail
    except ImportError:
        sys.stderr.write(
            "foxtrail-trail: this Python can't import foxtrail_trail, so its agent runs are not "
            "sent. Install foxtrail-agent-trail in the environment the program runs in.\n"
        )
        return
    try:
        foxtrail_trail.start()
    except Exception:
        pass


try:
    _chain()
except Exception:
    pass
_start()
