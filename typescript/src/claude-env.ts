/**
 * The environment that points the Claude Code CLI's telemetry at Foxtrail.
 *
 * Used for the Claude Agent SDK's child process (set in `process.env`, which
 * the SDK passes on, or merged into `options.env` by the `/claude` drop-in),
 * for `foxtrail-trail run claude ...`, and printed by `foxtrail-trail env`.
 *
 * Only the LOGS settings are set, and only where not already set:
 *
 *     CLAUDE_CODE_ENABLE_TELEMETRY=1
 *     OTEL_LOGS_EXPORTER=otlp
 *     OTEL_EXPORTER_OTLP_LOGS_PROTOCOL=http/protobuf
 *     OTEL_EXPORTER_OTLP_LOGS_ENDPOINT={url}/api/otel/v1/logs
 *     OTEL_EXPORTER_OTLP_LOGS_HEADERS=Authorization=Bearer {token}
 *     OTEL_METRICS_EXPORTER=none
 *     OTEL_RESOURCE_ATTRIBUTES  (extended with foxtrail.* and vcs.* keys)
 *     OTEL_LOG_TOOL_DETAILS=1   (only with FOXTRAIL_CLAUDE_TOOL_DETAILS=1)
 *
 * When the team already sends Claude Code's logs somewhere (OTEL_LOGS_EXPORTER
 * or OTEL_EXPORTER_OTLP_LOGS_ENDPOINT set), the logs settings are left alone.
 * When OTEL_EXPORTER_OTLP_HEADERS is set, they are left alone too: Claude
 * Code adds those headers to every OTLP request, so it would send the team's
 * other backend's key to Foxtrail.
 */
import { debug } from "./log.js";
import type { Settings } from "./settings.js";
import type { Refs } from "./vcs.js";

type Env = Record<string, string | undefined>;

export function logsEndpoint(url: string): string {
  return `${url}/api/otel/v1/logs`;
}

export function parseResourceAttributes(value: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of (value ?? "").split(",")) {
    const at = item.indexOf("=");
    if (at <= 0) continue;
    const key = item.slice(0, at).trim();
    if (!key) continue;
    const raw = item.slice(at + 1).trim();
    let v = raw;
    try {
      v = decodeURIComponent(raw);
    } catch {
      // keep the raw text
    }
    out.set(key, v);
  }
  return out;
}

export function resourcePairs(settings: Pick<Settings, "agent" | "step" | "autonomous">, refs: Refs): [string, string][] {
  const pairs: [string, string][] = [["foxtrail.autonomous", settings.autonomous === false ? "false" : "true"]];
  if (settings.agent) pairs.push(["foxtrail.agent", settings.agent]);
  if (settings.step) pairs.push(["foxtrail.step", settings.step]);
  if (refs.repositoryUrl) pairs.push(["vcs.repository.url.full", refs.repositoryUrl]);
  if (refs.branch) pairs.push(["vcs.ref.head.name", refs.branch]);
  return pairs;
}

export function encodePairs(pairs: [string, string][]): string {
  return pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join(",");
}

/** `existing` plus the pairs whose keys it doesn't already have. */
export function extendResourceAttributes(existing: string | undefined, pairs: [string, string][]): string {
  const have = parseResourceAttributes(existing);
  const extra = pairs.filter(([k]) => !have.has(k));
  const parts = [(existing ?? "").trim().replace(/^,+|,+$/g, ""), encodePairs(extra)].filter((p) => p);
  return parts.join(",");
}

export function logsVariables(settings: Pick<Settings, "url" | "token" | "claudeToolDetails">): Record<string, string> {
  const out: Record<string, string> = {
    CLAUDE_CODE_ENABLE_TELEMETRY: "1",
    OTEL_LOGS_EXPORTER: "otlp",
    OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: "http/protobuf",
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: logsEndpoint(settings.url ?? ""),
    OTEL_EXPORTER_OTLP_LOGS_HEADERS: `Authorization=Bearer ${settings.token ?? ""}`,
    OTEL_METRICS_EXPORTER: "none",
  };
  if (settings.claudeToolDetails) out.OTEL_LOG_TOOL_DETAILS = "1";
  return out;
}

/** Why the LOGS settings must be left alone, or undefined. */
export function logsTaken(settings: Pick<Settings, "url">, env: Env): string | undefined {
  const exporter = (env.OTEL_LOGS_EXPORTER ?? "").trim();
  const endpoint = (env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT ?? "").trim();
  const ours = endpoint === logsEndpoint(settings.url ?? "");
  if (endpoint && !ours) return "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT already points elsewhere";
  if (exporter && !ours) return "OTEL_LOGS_EXPORTER is already set";
  if ((env.OTEL_EXPORTER_OTLP_HEADERS ?? "").trim() && !ours) {
    return "OTEL_EXPORTER_OTLP_HEADERS is set (Claude Code would send those headers to Foxtrail too)";
  }
  return undefined;
}

/**
 * The variables to add to `env` for the Claude Code CLI (keys `env` doesn't
 * set yet, plus OTEL_RESOURCE_ATTRIBUTES extended). `env` is not changed.
 */
export function claudeEnvChanges(settings: Settings, refs: Refs, env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  if (!settings.url || !settings.token) return out;
  const reason = logsTaken(settings, env);
  if (reason) {
    debug(`Claude Code logs not switched on: ${reason}`);
  } else {
    for (const [key, value] of Object.entries(logsVariables(settings))) {
      if (!(env[key] ?? "").trim()) out[key] = value;
    }
  }
  const before = env.OTEL_RESOURCE_ATTRIBUTES;
  const after = extendResourceAttributes(before, resourcePairs(settings, refs));
  if (after !== (before ?? "")) out.OTEL_RESOURCE_ATTRIBUTES = after;
  return out;
}

/** Set the variables in `env` where not set. Returns the names set. */
export function applyClaudeEnv(env: Env, settings: Settings, refs: Refs): string[] {
  const changes = claudeEnvChanges(settings, refs, env);
  for (const [k, v] of Object.entries(changes)) env[k] = v;
  return Object.keys(changes);
}
