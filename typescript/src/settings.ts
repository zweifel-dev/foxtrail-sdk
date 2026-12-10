import { basename, extname } from "node:path";

/** Options for `start()`. Every one is optional; arguments win over the environment. */
export interface StartOptions {
  /** Agent name (`FOXTRAIL_AGENT`). Shown as the agent in Foxtrail. */
  agent?: string;
  /** Step name (`FOXTRAIL_STEP`), for example `docs` or `review`. */
  step?: string;
  /** `true` (default) for agents that run on their own; `false` for an assistant a person drives. */
  autonomous?: boolean;
  /** Foxtrail address (`FOXTRAIL_URL`), for example `https://foxtrail.example.com`. */
  url?: string;
  /** Token from Integrations > Agent telemetry (`FOXTRAIL_TOKEN`). */
  token?: string;
  /** The working copy the agent changes, when it is not the current folder (`FOXTRAIL_REPO_PATH`). */
  repoPath?: string;
  /** Service name for spans this package creates. Default: `OTEL_SERVICE_NAME`, else the agent name, else the script name. */
  serviceName?: string;
  /** Turn the package off (`FOXTRAIL_DISABLED`). */
  disabled?: boolean;
  /** Print what the package does and any export failure to stderr (`FOXTRAIL_DEBUG`). */
  debug?: boolean;
}

export interface Settings {
  url?: string;
  token?: string;
  agent?: string;
  step?: string;
  autonomous: boolean;
  repoPath?: string;
  serviceName: string;
  disabled: boolean;
  debug: boolean;
  claudeToolDetails: boolean;
}

type Env = Record<string, string | undefined>;

const TRUE = new Set(["1", "true", "yes", "on"]);
const FALSE = new Set(["0", "false", "no", "off"]);

export function envFlag(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toLowerCase();
  if (TRUE.has(v)) return true;
  if (FALSE.has(v)) return false;
  return undefined;
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim();
  return v === "" ? undefined : v;
}

const SUFFIXES = ["/api/otel/v1/traces", "/api/otel/v1/logs", "/api/otel/v1", "/api/otel"];

/** The Foxtrail address without a trailing slash or a pasted OTLP path. */
export function normalizeUrl(value: string | undefined): string | undefined {
  let v = text(value);
  if (!v) return undefined;
  v = v.replace(/\/+$/, "");
  for (const suffix of SUFFIXES) {
    if (v.toLowerCase().endsWith(suffix)) {
      v = v.slice(0, -suffix.length).replace(/\/+$/, "");
      break;
    }
  }
  return v || undefined;
}

function serviceFromEnv(env: Env): string | undefined {
  const own = text(env.OTEL_SERVICE_NAME);
  if (own) return own;
  const attrs = env.OTEL_RESOURCE_ATTRIBUTES ?? "";
  for (const pair of attrs.split(",")) {
    const at = pair.indexOf("=");
    if (at > 0 && pair.slice(0, at).trim() === "service.name") {
      try {
        return text(decodeURIComponent(pair.slice(at + 1))) ?? undefined;
      } catch {
        return text(pair.slice(at + 1));
      }
    }
  }
  return undefined;
}

function scriptName(argv: string[]): string | undefined {
  const script = argv[1];
  if (!script) return undefined;
  const name = basename(script, extname(script));
  return name === "" ? undefined : name;
}

export function resolveSettings(options: StartOptions = {}, env: Env = process.env, argv: string[] = process.argv): Settings {
  const o = options && typeof options === "object" ? options : {};
  const agent = text(o.agent) ?? text(env.FOXTRAIL_AGENT);
  return {
    url: normalizeUrl(o.url) ?? normalizeUrl(env.FOXTRAIL_URL),
    token: text(o.token) ?? text(env.FOXTRAIL_TOKEN),
    agent,
    step: text(o.step) ?? text(env.FOXTRAIL_STEP),
    autonomous: typeof o.autonomous === "boolean" ? o.autonomous : true,
    repoPath: text(o.repoPath) ?? text(env.FOXTRAIL_REPO_PATH),
    serviceName: text(o.serviceName) ?? serviceFromEnv(env) ?? agent ?? scriptName(argv) ?? "node",
    disabled: typeof o.disabled === "boolean" ? o.disabled : envFlag(env.FOXTRAIL_DISABLED) ?? false,
    debug: typeof o.debug === "boolean" ? o.debug : envFlag(env.FOXTRAIL_DEBUG) ?? false,
    claudeToolDetails: envFlag(env.FOXTRAIL_CLAUDE_TOOL_DETAILS) ?? false,
  };
}
