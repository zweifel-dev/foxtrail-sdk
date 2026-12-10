"""Settings: arguments win over environment variables.

| Argument     | Variable                       |
|--------------|--------------------------------|
| url          | FOXTRAIL_URL                   |
| token        | FOXTRAIL_TOKEN                 |
| agent        | FOXTRAIL_AGENT                 |
| step         | FOXTRAIL_STEP                  |
| repo_path    | FOXTRAIL_REPO_PATH             |
| autonomous   | (argument only, default True)  |
|              | FOXTRAIL_DISABLED              |
|              | FOXTRAIL_DEBUG                 |
|              | FOXTRAIL_CLAUDE_TOOL_DETAILS   |
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Mapping, Optional

TRUE = ("1", "true", "yes", "on")
_SUFFIXES = ("/api/otel/v1/traces", "/api/otel/v1/logs", "/api/otel/v1", "/api/otel")


def truthy(value: Optional[str]) -> bool:
    return (value or "").strip().lower() in TRUE


def _clean(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    value = str(value).strip()
    return value or None


def base_url(url: Optional[str]) -> Optional[str]:
    """The Foxtrail address without a trailing slash or a pasted OTLP path."""
    url = _clean(url)
    if not url:
        return None
    url = url.rstrip("/")
    for suffix in _SUFFIXES:
        if url.lower().endswith(suffix):
            url = url[: -len(suffix)].rstrip("/")
            break
    return url or None


@dataclass(frozen=True)
class Settings:
    url: Optional[str] = None
    token: Optional[str] = None
    agent: Optional[str] = None
    step: Optional[str] = None
    autonomous: bool = True
    repo_path: Optional[str] = None
    disabled: bool = False
    debug: bool = False
    claude_tool_details: bool = False

    @property
    def configured(self) -> bool:
        return bool(self.url and self.token)

    @property
    def active(self) -> bool:
        return self.configured and not self.disabled

    @property
    def traces_endpoint(self) -> str:
        return f"{self.url}/api/otel/v1/traces"

    @property
    def logs_endpoint(self) -> str:
        return f"{self.url}/api/otel/v1/logs"

    @classmethod
    def load(
        cls,
        agent: Optional[str] = None,
        step: Optional[str] = None,
        autonomous: Optional[bool] = True,
        url: Optional[str] = None,
        token: Optional[str] = None,
        repo_path: Optional[str] = None,
        environ: Optional[Mapping[str, str]] = None,
    ) -> "Settings":
        env = os.environ if environ is None else environ
        return cls(
            url=base_url(url if _clean(url) else env.get("FOXTRAIL_URL")),
            token=_clean(token) or _clean(env.get("FOXTRAIL_TOKEN")),
            agent=_clean(agent) or _clean(env.get("FOXTRAIL_AGENT")),
            step=_clean(step) or _clean(env.get("FOXTRAIL_STEP")),
            autonomous=True if autonomous is None else bool(autonomous),
            repo_path=_clean(repo_path) or _clean(env.get("FOXTRAIL_REPO_PATH")),
            disabled=truthy(env.get("FOXTRAIL_DISABLED")),
            debug=truthy(env.get("FOXTRAIL_DEBUG")),
            claude_tool_details=truthy(env.get("FOXTRAIL_CLAUDE_TOOL_DETAILS")),
        )
