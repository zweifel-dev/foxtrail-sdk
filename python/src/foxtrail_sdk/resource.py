"""The resource on everything Foxtrail receives.

`service.name` is the team's own (OTEL_SERVICE_NAME, OTEL_RESOURCE_ATTRIBUTES
or the provider they set up), else the agent name, else the script name.
Then `telemetry.distro.*`, `foxtrail.autonomous`, `foxtrail.agent`,
`foxtrail.step`, `vcs.repository.url.full` and `vcs.ref.head.name` (at
start). When the package joins the team's provider, these are merged
into Foxtrail's copy only; the team's resource is not changed.
"""

from __future__ import annotations

import os
import sys
import threading
from typing import Dict, Mapping, Optional, Tuple
from urllib.parse import unquote

from opentelemetry.sdk.resources import Resource

from ._version import DISTRO_NAME, __version__
from .allowlist import filter_attributes
from .settings import Settings
from .vcs import Refs


def parse_resource_attributes(value: Optional[str]) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for item in (value or "").split(","):
        key, sep, val = item.partition("=")
        if sep and key.strip():
            out[key.strip()] = unquote(val.strip())
    return out


def team_service_name(environ: Optional[Mapping[str, str]] = None) -> Optional[str]:
    env = os.environ if environ is None else environ
    name = (env.get("OTEL_SERVICE_NAME") or "").strip()
    if name:
        return name
    return parse_resource_attributes(env.get("OTEL_RESOURCE_ATTRIBUTES")).get("service.name") or None


def script_name() -> str:
    argv0 = sys.argv[0] if sys.argv and sys.argv[0] else ""
    base = os.path.basename(argv0)
    if base in ("", "-c", "-m", "__main__.py"):
        main = sys.modules.get("__main__")
        spec = getattr(main, "__spec__", None)
        if spec is not None and getattr(spec, "name", None):
            return spec.name.replace(".__main__", "")
        return "python"
    for ext in (".py", ".pyw", ".exe"):
        if base.endswith(ext):
            base = base[: -len(ext)]
    return base or "python"


def usable_service_name(name: Optional[object]) -> Optional[str]:
    name = str(name).strip() if name else ""
    return name if name and not name.startswith("unknown_service") else None


def foxtrail_attributes(settings: Settings, refs: Refs) -> Dict[str, object]:
    attrs: Dict[str, object] = {
        "telemetry.distro.name": DISTRO_NAME,
        "telemetry.distro.version": __version__,
        "foxtrail.autonomous": bool(settings.autonomous),
    }
    if settings.agent:
        attrs["foxtrail.agent"] = settings.agent
    if settings.step:
        attrs["foxtrail.step"] = settings.step
    if refs.repository_url:
        attrs["vcs.repository.url.full"] = refs.repository_url
    if refs.branch:
        attrs["vcs.ref.head.name"] = refs.branch
    return attrs


class Resources:
    """Foxtrail's resource, and the copies merged onto team resources."""

    def __init__(self, settings: Settings, refs: Refs):
        self.settings = settings
        self.ours = foxtrail_attributes(settings, refs)
        self.fallback_name = usable_service_name(team_service_name()) or settings.agent or script_name()
        self.own = Resource({**self.ours, "service.name": self.fallback_name})
        self._merged: Dict[int, Tuple[Resource, Resource]] = {}
        self._lock = threading.Lock()

    def provider_resource(self) -> Resource:
        """For the provider the package installs: the SDK's defaults and
        OTEL_RESOURCE_ATTRIBUTES, then ours."""
        base = Resource.create({})
        name = usable_service_name(base.attributes.get("service.name")) or self.fallback_name
        return base.merge(Resource({**self.ours, "service.name": name}))

    def for_copy(self, team: Optional[Resource]) -> Resource:
        if team is None:
            return self.own
        key = id(team)
        found = self._merged.get(key)
        if found is not None and found[0] is team:
            return found[1]
        attrs = filter_attributes(team.attributes, resource=True)
        attrs.update(self.ours)
        attrs["service.name"] = usable_service_name(team.attributes.get("service.name")) or self.fallback_name
        merged = Resource(attrs)
        with self._lock:
            if len(self._merged) > 32:
                self._merged.clear()
            self._merged[key] = (team, merged)
        return merged
