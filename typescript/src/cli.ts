/**
 * `foxtrail-trail`: run an agent with Foxtrail on, check the settings, or
 * print the environment lines for Claude Code.
 *
 *   foxtrail-trail run node agent.js        # node: adds --import foxtrail-agent-trail/register
 *   foxtrail-trail run claude -p "..."      # claude: telemetry environment, session id, commits
 *   foxtrail-trail check                    # sends one test record and says what Foxtrail answered
 *   foxtrail-trail env --format bash        # bash | powershell | dockerfile | github-actions | kubernetes
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyClaudeEnv, encodePairs, logsVariables, resourcePairs } from "./claude-env.js";
import { ensureCore, shutdownCore } from "./core.js";
import { encodeSpans, post, tracesEndpoint } from "./exporter.js";
import { setDebug } from "./log.js";
import { ownRecord } from "./refs.js";
import { Resources } from "./resource.js";
import { type Settings, resolveSettings } from "./settings.js";
import { reader } from "./vcs.js";
import { VERSION } from "./version.js";

export type Out = {
  out: (s: string) => void;
  err: (s: string) => void;
  /** Called when the wrapped command was ended by a signal (the bin raises it again). */
  signal?: (sig: NodeJS.Signals) => void;
};
const STD: Out = { out: (s) => process.stdout.write(`${s}\n`), err: (s) => process.stderr.write(`${s}\n`) };

const USAGE = `foxtrail-trail ${VERSION}: send agent runs to Foxtrail

Usage:
  foxtrail-trail run <command> [args...]   Run a command with Foxtrail on
  foxtrail-trail check [--url URL] [--token TOKEN]
                                           Send one test record and say what Foxtrail answered
  foxtrail-trail env [--format FORMAT] [--url URL] [--token TOKEN] [--agent NAME] [--step NAME]
                                           Print the environment for Claude Code and claude -p
                                           FORMAT: bash (default), powershell, dockerfile,
                                           github-actions, kubernetes

Settings come from FOXTRAIL_URL and FOXTRAIL_TOKEN (Integrations > Agent telemetry),
and optionally FOXTRAIL_AGENT, FOXTRAIL_STEP, FOXTRAIL_REPO_PATH, FOXTRAIL_DEBUG.`;

// ---------------------------------------------------------------- run

const NODE_COMMANDS = new Set(["node", "nodejs", "npx", "npm", "pnpm", "yarn", "tsx", "ts-node"]);
const CLAUDE_SUBCOMMANDS = new Set(["config", "mcp", "migrate-installer", "setup-token", "doctor", "update", "install", "plugin", "plugins", "agents"]);

export type CommandKind = "node" | "claude" | "other";

export function commandKind(command: string): CommandKind {
  const name = (command.split(/[\\/]/).pop() ?? command).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
  if (NODE_COMMANDS.has(name)) return "node";
  if (name === "claude") return "claude";
  return "other";
}

/**
 * `claude` arguments with `--session-id <uuid>` added unless they already
 * pick or resume a session (or run a subcommand). Returns the session id
 * when it is known.
 */
export function withSessionId(args: string[], makeId: () => string = randomUUID): { args: string[]; sessionId?: string } {
  const firstPositional = args.find((a) => !a.startsWith("-"));
  if (firstPositional !== undefined && args.indexOf(firstPositional) === 0 && CLAUDE_SUBCOMMANDS.has(firstPositional)) {
    return { args };
  }
  let picked = false;
  let sessionId: string | undefined;
  let fork = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") break;
    const next = args[i + 1];
    const value = next !== undefined && !next.startsWith("-") ? next : undefined;
    if (a === "--session-id") {
      picked = true;
      sessionId = value;
    } else if (a.startsWith("--session-id=")) {
      picked = true;
      sessionId = a.slice("--session-id=".length) || undefined;
    } else if (a === "--resume" || a === "-r") {
      picked = true;
      sessionId = value;
    } else if (a.startsWith("--resume=")) {
      picked = true;
      sessionId = a.slice("--resume=".length) || undefined;
    } else if (a === "--continue" || a === "-c") {
      picked = true;
    } else if (a === "--fork-session") {
      fork = true;
    }
  }
  if (picked) return { args, sessionId: fork ? undefined : sessionId };
  const id = makeId();
  return { args: ["--session-id", id, ...args], sessionId: id };
}

function supportsImportFlag(version = process.versions.node): boolean {
  const [major, minor] = version.split(".").map(Number);
  return major > 20 || (major === 20 && minor >= 6) || (major === 18 && minor >= 19);
}

/** How the child's Node finds the register module: by name when the app has the package, else by file. */
export function registerFlag(cwd = process.cwd(), useImport = supportsImportFlag()): string {
  let byName = false;
  try {
    createRequire(join(cwd, "noop.js")).resolve("foxtrail-agent-trail/register");
    byName = true;
  } catch {
    byName = false;
  }
  if (byName) return useImport ? "--import=foxtrail-agent-trail/register" : "--require=foxtrail-agent-trail/register";
  const here = dirname(fileURLToPath(import.meta.url));
  if (useImport) return `--import=${pathToFileURL(join(here, "register.js")).href}`;
  return `--require="${join(here, "register.cjs").replace(/"/g, '\\"')}"`;
}

export function withNodeOptions(existing: string | undefined, flag: string): string {
  const current = (existing ?? "").trim();
  if (current.includes("foxtrail-agent-trail/register") || current.includes(flag)) return current;
  return current ? `${current} ${flag}` : flag;
}

const FORWARD: NodeJS.Signals[] = ["SIGTERM", "SIGHUP", "SIGQUIT", "SIGINT"];

export async function run(command: string[], io: Out = STD): Promise<number> {
  if (command.length === 0) {
    io.err("foxtrail-trail run: give the command to run, for example: foxtrail-trail run node agent.js");
    return 2;
  }
  const settings = resolveSettings({});
  if (settings.debug) setDebug(true);
  const configured = !!(settings.url && settings.token) && !settings.disabled;
  if (!configured && !settings.disabled) {
    io.err("foxtrail-trail: FOXTRAIL_URL and FOXTRAIL_TOKEN are not both set: running the command without Foxtrail.");
  }
  const [cmd, ...rest] = command;
  let args = rest;
  const env: Record<string, string | undefined> = { ...process.env };
  const kind = commandKind(cmd);
  let sessionId: string | undefined;
  if (configured && kind === "node") {
    env.NODE_OPTIONS = withNodeOptions(env.NODE_OPTIONS, registerFlag());
  } else if (configured && kind === "claude") {
    applyClaudeEnv(env, settings, reader(settings.repoPath).refs());
    const found = withSessionId(args);
    args = found.args;
    sessionId = found.sessionId;
  }

  let child: ChildProcess;
  try {
    child = spawn(cmd, args, { stdio: "inherit", env, shell: process.platform === "win32" });
  } catch (e) {
    io.err(`foxtrail-trail: could not start ${cmd}: ${e instanceof Error ? e.message : String(e)}`);
    return 127;
  }

  let watch: NodeJS.Timeout | undefined;
  const core = configured && sessionId ? ensureCore({ serviceName: settings.agent ?? "claude-code" }, false) : undefined;
  if (core && sessionId) {
    const path = settings.repoPath;
    core.watcher.begin(sessionId, path);
    watch = setInterval(() => {
      try {
        core.watcher.moved(sessionId as string);
      } catch {
        // never stop the command over a refs record
      }
    }, 2000);
    watch.unref();
  }

  const handlers = new Map<NodeJS.Signals, () => void>();
  for (const sig of FORWARD) {
    const h = () => {
      // Ctrl-C in a terminal reaches the child already (same process group).
      if (sig === "SIGINT" && process.stdin.isTTY) return;
      try {
        child.kill(sig);
      } catch {
        // gone already
      }
    };
    handlers.set(sig, h);
    process.on(sig, h);
  }

  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  if (watch) clearInterval(watch);
  if (core && sessionId) {
    try {
      core.watcher.ended(sessionId);
    } catch {
      // nothing to report
    }
    await shutdownCore();
  }
  for (const [sig, h] of handlers) process.removeListener(sig, h);
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code === "ENOENT" ? 127 : 126;
    io.err(`foxtrail-trail: could not run ${cmd}: ${result.error.message}`);
    return code;
  }
  if (result.signal) {
    io.signal?.(result.signal);
    return 128 + (osSignal(result.signal) ?? 0);
  }
  return result.code ?? 1;
}

function osSignal(sig: NodeJS.Signals): number | undefined {
  const map: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGTERM: 15 };
  return map[sig];
}

// ---------------------------------------------------------------- check

export interface CheckResult {
  ok: boolean;
  status?: number;
  message: string;
}

export async function check(settings: Settings, timeoutMs = 10000): Promise<CheckResult> {
  if (!settings.url) return { ok: false, message: "FOXTRAIL_URL is not set. Copy the address from Integrations > Agent telemetry in Foxtrail." };
  if (!settings.token) return { ok: false, message: "FOXTRAIL_TOKEN is not set. Create a token on Integrations > Agent telemetry in Foxtrail." };
  const endpoint = tracesEndpoint(settings.url);
  const resources = new Resources(settings, reader(settings.repoPath).refs());
  let body: Uint8Array;
  try {
    body = encodeSpans([ownRecord("foxtrail.check", { "foxtrail.check": true }, resources.own)]);
  } catch (e) {
    return { ok: false, message: `Could not build the test record: ${e instanceof Error ? e.message : String(e)}` };
  }
  const r = await post(endpoint, settings.token, body, timeoutMs);
  if (r.status === undefined) {
    return { ok: false, message: `Could not reach Foxtrail at ${settings.url} (${r.text}). Check FOXTRAIL_URL and that this machine can reach it.` };
  }
  if (r.status >= 200 && r.status < 300) {
    return { ok: true, status: r.status, message: `Foxtrail received the test record. The address, the token and the switch are right.` };
  }
  if (r.status === 401 || r.status === 403) {
    return { ok: false, status: r.status, message: `Foxtrail answered ${r.status}: the token is wrong or was revoked. Copy it again from Integrations > Agent telemetry.` };
  }
  if (r.status === 404) {
    return {
      ok: false,
      status: r.status,
      message: `Foxtrail answered 404: agent telemetry is switched off in Foxtrail (Integrations > Agent telemetry), or ${settings.url} is not the Foxtrail address.`,
    };
  }
  return { ok: false, status: r.status, message: `Foxtrail answered ${r.status}. Try again later; if it keeps happening, tell your Foxtrail admin.` };
}

// ---------------------------------------------------------------- env

export const FORMATS = ["bash", "powershell", "dockerfile", "github-actions", "kubernetes"] as const;
export type Format = (typeof FORMATS)[number];

const HEADER = "OTEL_EXPORTER_OTLP_LOGS_HEADERS";

function sq(v: string): string {
  return `'${v.replace(/'/g, `'\\''`)}'`;
}
function psq(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}
function dq(v: string): string {
  return `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** The Claude Code environment in one of the formats. The token is printed only for bash and PowerShell. */
export function envText(settings: Settings, format: Format): string {
  const vars = logsVariables({ url: settings.url, token: "TOKEN", claudeToolDetails: settings.claudeToolDetails });
  delete vars[HEADER];
  const attrs = encodePairs(resourcePairs(settings, {}));
  const all: [string, string][] = [...Object.entries(vars), ["OTEL_RESOURCE_ATTRIBUTES", attrs]];
  const lines: string[] = [];
  switch (format) {
    case "bash": {
      lines.push("# Claude Code and claude -p send their telemetry to Foxtrail");
      for (const [k, v] of all) lines.push(`export ${k}=${sq(v)}`);
      if (settings.token) lines.push(`export ${HEADER}=${sq(`Authorization=Bearer ${settings.token}`)}`);
      else lines.push(`export ${HEADER}="Authorization=Bearer \${FOXTRAIL_TOKEN}"  # set FOXTRAIL_TOKEN first`);
      break;
    }
    case "powershell": {
      lines.push("# Claude Code and claude -p send their telemetry to Foxtrail");
      for (const [k, v] of all) lines.push(`$env:${k} = ${psq(v)}`);
      if (settings.token) lines.push(`$env:${HEADER} = ${psq(`Authorization=Bearer ${settings.token}`)}`);
      else lines.push(`$env:${HEADER} = "Authorization=Bearer $env:FOXTRAIL_TOKEN"  # set FOXTRAIL_TOKEN first`);
      break;
    }
    case "dockerfile": {
      lines.push("# Claude Code and claude -p send their telemetry to Foxtrail");
      for (const [k, v] of all) lines.push(`ENV ${k}=${dq(v)}`);
      lines.push("# Keep the token out of the image; pass it when the container starts:");
      lines.push(`#   docker run -e ${HEADER}="Authorization=Bearer $FOXTRAIL_TOKEN" ...`);
      break;
    }
    case "github-actions": {
      lines.push("# Add to the job (or step) that runs claude. Store the token as the secret FOXTRAIL_TOKEN.");
      lines.push("env:");
      for (const [k, v] of all) lines.push(`  ${k}: ${dq(v)}`);
      lines.push(`  ${HEADER}: "Authorization=Bearer \${{ secrets.FOXTRAIL_TOKEN }}"`);
      break;
    }
    case "kubernetes": {
      lines.push("# Container env. Store the token in a Secret: kubectl create secret generic foxtrail --from-literal=token=...");
      lines.push("env:");
      lines.push("  - name: FOXTRAIL_TOKEN");
      lines.push("    valueFrom:");
      lines.push("      secretKeyRef:");
      lines.push("        name: foxtrail");
      lines.push("        key: token");
      for (const [k, v] of all) {
        lines.push(`  - name: ${k}`);
        lines.push(`    value: ${dq(v)}`);
      }
      lines.push(`  - name: ${HEADER}`);
      lines.push(`    value: "Authorization=Bearer $(FOXTRAIL_TOKEN)"`);
      break;
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- main

function flagValue(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return undefined;
}

export async function main(argv: string[], io: Out = STD): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (!command || command === "help" || command === "--help" || command === "-h") {
      io.out(USAGE);
      return command ? 0 : 2;
    }
    if (command === "--version" || command === "-V" || command === "version") {
      io.out(VERSION);
      return 0;
    }
    if (command === "run") return await run(rest[0] === "--" ? rest.slice(1) : rest, io);
    if (command === "check") {
      const settings = resolveSettings({ url: flagValue(rest, "--url"), token: flagValue(rest, "--token") });
      const r = await check(settings);
      if (settings.url) io.out(`Checked ${tracesEndpoint(settings.url)}`);
      (r.ok ? io.out : io.err)(r.message);
      return r.ok ? 0 : 1;
    }
    if (command === "env") {
      const format = (flagValue(rest, "--format") ?? "bash") as Format;
      if (!FORMATS.includes(format)) {
        io.err(`foxtrail-trail env: unknown format "${format}". Use one of: ${FORMATS.join(", ")}.`);
        return 2;
      }
      const settings = resolveSettings({
        url: flagValue(rest, "--url"),
        token: flagValue(rest, "--token"),
        agent: flagValue(rest, "--agent"),
        step: flagValue(rest, "--step"),
      });
      if (!settings.url) {
        io.err("foxtrail-trail env: set FOXTRAIL_URL or pass --url https://foxtrail.example.com");
        return 2;
      }
      io.out(envText(settings, format));
      return 0;
    }
    io.err(`foxtrail-trail: unknown command "${command}".\n\n${USAGE}`);
    return 2;
  } catch (e) {
    io.err(`foxtrail-trail: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
