"""The environment that points the Claude Code CLI's telemetry at Foxtrail.

Used for the Claude Agent SDK's child process (set in `os.environ`, which
the SDK passes on), for `foxtrail-trail run claude ...`, and printed by
`foxtrail-trail env`.

Only the LOGS settings are set, and only where not already set:

    CLAUDE_CODE_ENABLE_TELEMETRY=1
    OTEL_LOGS_EXPORTER=otlp
    OTEL_EXPORTER_OTLP_LOGS_PROTOCOL=http/protobuf
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT={url}/api/otel/v1/logs
    OTEL_EXPORTER_OTLP_LOGS_HEADERS=Authorization=Bearer {token}
    OTEL_METRICS_EXPORTER=none
    OTEL_RESOURCE_ATTRIBUTES  (extended with foxtrail.* and vcs.* keys)
    OTEL_LOG_TOOL_DETAILS=1   (only with FOXTRAIL_CLAUDE_TOOL_DETAILS=1)

When the team already sends Claude Code's logs somewhere (OTEL_LOGS_EXPORTER
or OTEL_EXPORTER_OTLP_LOGS_ENDPOINT set), the logs settings are left alone.
When OTEL_EXPORTER_OTLP_HEADERS is set, they are left alone too: Claude
Code adds those headers to every OTLP request, so it would send the
team's other backend's key to Foxtrail.
"""

from __future__ import annotations

from typing import Dict, List, MutableMapping, Optional, Tuple
from urllib.parse import quote

from ..log import debug
from ..resource import parse_resource_attributes
from ..settings import Settings
from ..vcs import Refs


def resource_pairs(settings: Settings, refs: Refs, autonomous: Optional[bool]) -> List[Tuple[str, str]]:
    pairs: List[Tuple[str, str]] = []
    if autonomous is not None:
        pairs.append(("foxtrail.autonomous", "true" if autonomous else "false"))
    if settings.agent:
        pairs.append(("foxtrail.agent", settings.agent))
    if settings.step:
        pairs.append(("foxtrail.step", settings.step))
    if refs.repository_url:
        pairs.append(("vcs.repository.url.full", refs.repository_url))
    if refs.branch:
        pairs.append(("vcs.ref.head.name", refs.branch))
    return pairs


def encode_pairs(pairs: List[Tuple[str, str]]) -> str:
    return ",".join(f"{k}={quote(str(v), safe='')}" for k, v in pairs)


def extend_resource_attributes(existing: Optional[str], pairs: List[Tuple[str, str]]) -> str:
    """`existing` plus the pairs whose keys it doesn't already have."""
    have = parse_resource_attributes(existing)
    extra = [(k, v) for k, v in pairs if k not in have]
    parts = [p for p in [(existing or "").strip().strip(","), encode_pairs(extra)] if p]
    return ",".join(parts)


def logs_variables(settings: Settings) -> Dict[str, str]:
    out = {
        "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
        "OTEL_LOGS_EXPORTER": "otlp",
        "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL": "http/protobuf",
        "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT": settings.logs_endpoint,
        "OTEL_EXPORTER_OTLP_LOGS_HEADERS": f"Authorization=Bearer {settings.token}",
        "OTEL_METRICS_EXPORTER": "none",
    }
    if settings.claude_tool_details:
        out["OTEL_LOG_TOOL_DETAILS"] = "1"
    return out


def logs_taken(settings: Settings, environ: MutableMapping[str, str]) -> Optional[str]:
    """Why the LOGS settings must be left alone, or None."""
    exporter = (environ.get("OTEL_LOGS_EXPORTER") or "").strip()
    endpoint = (environ.get("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT") or "").strip()
    ours = endpoint == settings.logs_endpoint
    if endpoint and not ours:
        return "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT already points elsewhere"
    if exporter and not ours:
        return "OTEL_LOGS_EXPORTER is already set"
    if (environ.get("OTEL_EXPORTER_OTLP_HEADERS") or "").strip() and not ours:
        return "OTEL_EXPORTER_OTLP_HEADERS is set (Claude Code would send those headers to Foxtrail too)"
    return None


def apply(
    environ: MutableMapping[str, str],
    settings: Settings,
    refs: Refs,
    autonomous: Optional[bool],
) -> List[str]:
    """Set the variables in `environ` where not set. Returns the names set."""
    changed: List[str] = []
    reason = logs_taken(settings, environ)
    if reason:
        debug("Claude Code logs not switched on: %s", reason)
    else:
        for key, value in logs_variables(settings).items():
            if not (environ.get(key) or "").strip():
                environ[key] = value
                changed.append(key)
    pairs = resource_pairs(settings, refs, autonomous)
    if pairs:
        before = environ.get("OTEL_RESOURCE_ATTRIBUTES")
        after = extend_resource_attributes(before, pairs)
        if after != (before or ""):
            environ["OTEL_RESOURCE_ATTRIBUTES"] = after
            changed.append("OTEL_RESOURCE_ATTRIBUTES")
    return changed
