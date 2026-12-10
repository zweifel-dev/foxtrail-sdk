/**
 * The resource on everything Foxtrail receives.
 *
 * `service.name` is the team's own (OTEL_SERVICE_NAME, OTEL_RESOURCE_ATTRIBUTES
 * or the provider they set up), else the agent name, else the script name.
 * Then `telemetry.distro.*`, `foxtrail.autonomous`, `foxtrail.agent`,
 * `foxtrail.step`, `vcs.repository.url.full` and `vcs.ref.head.name` (at
 * start). When the package joins the team's provider, these are merged into
 * Foxtrail's copy only; the team's resource is not changed.
 */
import type { Attributes } from "@opentelemetry/api";
import { filterAttributes } from "./allowlist.js";
import type { Settings } from "./settings.js";
import type { Refs } from "./vcs.js";
import { DISTRO_NAME, VERSION } from "./version.js";

/** The shape the OTLP encoder reads from a resource. */
export interface PlainResource {
  attributes: Attributes;
  schemaUrl?: string;
}

export function foxtrailAttributes(settings: Settings, refs: Refs): Attributes {
  const attrs: Attributes = {
    "telemetry.distro.name": DISTRO_NAME,
    "telemetry.distro.version": VERSION,
    "foxtrail.autonomous": settings.autonomous !== false,
  };
  if (settings.agent) attrs["foxtrail.agent"] = settings.agent;
  if (settings.step) attrs["foxtrail.step"] = settings.step;
  if (refs.repositoryUrl) attrs["vcs.repository.url.full"] = refs.repositoryUrl;
  if (refs.branch) attrs["vcs.ref.head.name"] = refs.branch;
  return attrs;
}

export function usableServiceName(name: unknown): string | undefined {
  const v = typeof name === "string" ? name.trim() : "";
  return v && !v.startsWith("unknown_service") ? v : undefined;
}

function teamAttributes(team: unknown): Attributes | undefined {
  try {
    const attrs = (team as { attributes?: Attributes } | undefined)?.attributes;
    return attrs && typeof attrs === "object" ? attrs : undefined;
  } catch {
    return undefined;
  }
}

/** Foxtrail's resource, and the copies merged onto team resources. */
export class Resources {
  ours: Attributes;
  own: PlainResource;
  private readonly fallbackName: string;
  private merged = new WeakMap<object, PlainResource>();

  constructor(settings: Settings, refs: Refs) {
    this.fallbackName = settings.serviceName;
    this.ours = foxtrailAttributes(settings, refs);
    this.own = { attributes: { ...this.ours, "service.name": this.fallbackName } };
  }

  /** Change agent, step or autonomy after start (a later `start()` call). */
  update(settings: Settings, refs: Refs): void {
    this.ours = foxtrailAttributes(settings, refs);
    this.own = { attributes: { ...this.ours, "service.name": this.fallbackName } };
    this.merged = new WeakMap();
  }

  /** Attributes for the provider the package installs. */
  providerAttributes(): Attributes {
    return { ...this.own.attributes };
  }

  forCopy(team: unknown): PlainResource {
    if (!team || typeof team !== "object") return this.own;
    const found = this.merged.get(team);
    if (found) return found;
    const source = teamAttributes(team);
    const attrs: Attributes = { ...filterAttributes(source, true), ...this.ours };
    attrs["service.name"] = usableServiceName(source?.["service.name"]) ?? this.fallbackName;
    const out: PlainResource = { attributes: attrs };
    this.merged.set(team, out);
    return out;
  }
}
