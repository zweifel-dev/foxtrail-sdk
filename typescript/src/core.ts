/**
 * The package's single state, shared by the ESM and CommonJS builds (it
 * lives on `globalThis`), so `--import foxtrail-agent-trail/register` and a
 * `require("foxtrail-agent-trail")` in the same process use one exporter.
 */
import { BatchSpanProcessor, type BasicTracerProvider } from "@opentelemetry/sdk-trace-base";
import { applyClaudeEnv } from "./claude-env.js";
import { FoxtrailExporter } from "./exporter.js";
import { switchOnFrameworks } from "./frameworks/index.js";
import { installed } from "./load.js";
import { debug, setDebug, warnOnce } from "./log.js";
import { FoxtrailSpanProcessor } from "./processor.js";
import { type AttachMode, attach, join, restoreGlobals } from "./provider.js";
import { Resources } from "./resource.js";
import { type Settings, type StartOptions, resolveSettings } from "./settings.js";
import { Watcher } from "./refs.js";
import { type Reader, reader } from "./vcs.js";

export const SCHEDULE_DELAY_MS = 5000;
const EXIT_FLUSH_MS = 2000;

export interface Core {
  settings: Settings;
  resources: Resources;
  exporter: FoxtrailExporter;
  processor: FoxtrailSpanProcessor;
  reader: Reader;
  watcher: Watcher;
}

interface State {
  core?: Core;
  /** Set once start() attached the processor (or found it handed out). */
  attached?: AttachMode;
  provider?: BasicTracerProvider;
  /** foxtrailSpanProcessor() was called: the team adds it themselves. */
  handedOut?: boolean;
  ready?: Promise<void>;
  /** start() ran and decided the package stays off (disabled). */
  off?: boolean;
  hooks?: { beforeExit: () => void; signal: (s: NodeJS.Signals) => void };
  shutdown?: Promise<void>;
}

const KEY = Symbol.for("foxtrail-agent-trail.state");

export function state(): State {
  const g = globalThis as unknown as Record<symbol, State>;
  if (!g[KEY]) g[KEY] = {};
  return g[KEY];
}

/** Build the exporter, batch and span processor once. Undefined when not configured. Never throws. */
export function ensureCore(options?: StartOptions, hooks = true): Core | undefined {
  const st = state();
  if (st.core) return st.core;
  if (st.off || st.shutdown) return undefined;
  const settings = resolveSettings(options);
  if (settings.debug) setDebug(true);
  if (settings.disabled) {
    debug("FOXTRAIL_DISABLED is set: nothing is sent");
    st.off = true;
    return undefined;
  }
  if (!settings.url || !settings.token) {
    const missing = [!settings.url && "FOXTRAIL_URL", !settings.token && "FOXTRAIL_TOKEN"].filter(Boolean).join(" and ");
    warnOnce("not-configured", `${missing} not set: agent telemetry is not sent to Foxtrail. The agent runs as usual.`);
    return undefined;
  }
  const rdr = reader(settings.repoPath);
  const resources = new Resources(settings, rdr.refs());
  const exporter = new FoxtrailExporter(settings.url, settings.token);
  const batch = new BatchSpanProcessor(exporter, {
    scheduledDelayMillis: SCHEDULE_DELAY_MS,
    exportTimeoutMillis: 15000,
    maxQueueSize: 2048,
    maxExportBatchSize: 512,
  });
  const processor = new FoxtrailSpanProcessor(batch, resources, () => rdr.refs());
  const watcher = new Watcher(
    (span) => processor.send(span),
    () => resources.own,
    (path) => (path ? reader(path) : rdr),
  );
  st.core = { settings, resources, exporter, processor, reader: rdr, watcher };
  if (hooks) installExitHooks(st.core);
  debug(`sending agent spans to ${exporter.endpoint}`);
  return st.core;
}

function withTimeout(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
    p.then(
      () => {
        clearTimeout(t);
        resolve();
      },
      () => {
        clearTimeout(t);
        resolve();
      },
    );
  });
}

/**
 * Flush on exit without changing how the process exits:
 * - `beforeExit` (the event loop ran dry): flush what is queued.
 * - SIGTERM / SIGINT: when the app has its own handler, flush in the
 *   background and let the app decide. When ours is the only one (Node
 *   would exit right away), flush for up to 2 s, then raise the signal
 *   again with our handler removed, so the process ends the way it would
 *   have.
 * A program that calls `process.exit()` should `await shutdown()` first.
 */
function installExitHooks(core: Core): void {
  const st = state();
  if (st.hooks) return;
  let flushing = false;
  const beforeExit = () => {
    if (flushing || core.processor.pending === 0) return;
    flushing = true;
    core.exporter.exiting = true;
    void withTimeout(core.processor.forceFlush(), EXIT_FLUSH_MS + 3000).finally(() => {
      flushing = false;
    });
  };
  const signal = (sig: NodeJS.Signals) => {
    core.exporter.exiting = true;
    const flush = withTimeout(core.processor.forceFlush(), EXIT_FLUSH_MS);
    if (process.listenerCount(sig) > 1) return;
    // Keep the process alive until the signal is raised again.
    const keepAlive = setTimeout(() => undefined, EXIT_FLUSH_MS + 1000);
    void flush.then(() => {
      process.removeListener(sig, signal);
      clearTimeout(keepAlive);
      process.kill(process.pid, sig);
    });
  };
  st.hooks = { beforeExit, signal };
  process.on("beforeExit", beforeExit);
  if (process.platform !== "win32") {
    process.on("SIGTERM", signal);
    process.on("SIGINT", signal);
  }
}

function removeExitHooks(): void {
  const st = state();
  if (!st.hooks) return;
  process.removeListener("beforeExit", st.hooks.beforeExit);
  process.removeListener("SIGTERM", st.hooks.signal);
  process.removeListener("SIGINT", st.hooks.signal);
  st.hooks = undefined;
}

/** start(): core, provider, Claude environment, frameworks. Never throws or rejects. */
export function startCore(options?: StartOptions): Promise<void> {
  const st = state();
  try {
    if (st.core && st.attached) {
      // Started already: a later call may name the agent, step or autonomy.
      if (options && (options.agent || options.step || typeof options.autonomous === "boolean")) {
        const s = st.core.settings;
        if (options.agent) s.agent = options.agent;
        if (options.step) s.step = options.step;
        if (typeof options.autonomous === "boolean") s.autonomous = options.autonomous;
        st.core.resources.update(s, st.core.reader.refs());
        debug("start() called again: agent, step and autonomy updated");
      }
      return st.ready ?? Promise.resolve();
    }
    const core = ensureCore(options);
    if (!core) return Promise.resolve();
    if (st.handedOut) {
      st.attached = "manual";
      debug("foxtrailSpanProcessor() was handed out: not attaching to the global provider");
    } else {
      const found = attach(core.processor, core.resources.providerAttributes(), (theirs) => {
        // The program registered its own provider after ours. If it was built
        // with foxtrailSpanProcessor() it already sends to Foxtrail.
        st.attached = st.handedOut ? "manual" : join(theirs, core.processor);
      });
      st.attached = found.mode;
      st.provider = found.provider;
    }
    if (installed("@anthropic-ai/claude-agent-sdk")) {
      const set = applyClaudeEnv(process.env, core.settings, core.reader.refs());
      if (set.length) debug(`Claude Agent SDK: set ${set.join(", ")} for the Claude Code CLI`);
    }
    st.ready = switchOnFrameworks().then(
      (on) => {
        if (on.length) debug(`frameworks switched on: ${on.join(", ")}`);
      },
      () => undefined,
    );
    return st.ready;
  } catch (e) {
    debug("start failed; the agent runs as usual", e);
    return Promise.resolve();
  }
}

/** Flush and stop. Never rejects. */
export function shutdownCore(): Promise<void> {
  const st = state();
  if (st.shutdown) return st.shutdown;
  const core = st.core;
  removeExitHooks();
  st.shutdown = (async () => {
    try {
      if (st.ready) await st.ready;
      if (core) {
        core.exporter.exiting = true;
        await core.processor.forceFlush();
        await core.processor.shutdown();
      }
      if (st.provider) await st.provider.shutdown().catch(() => undefined);
    } catch (e) {
      debug("shutdown failed", e);
    }
  })();
  return st.shutdown;
}

/** Flush what is queued. Never rejects. */
export async function flushCore(): Promise<void> {
  try {
    await state().core?.processor.forceFlush();
  } catch {
    // never rejects
  }
}

/** Tests only: forget everything (hooks, core, provider flags). */
export function _resetForTests(): void {
  removeExitHooks();
  restoreGlobals();
  const g = globalThis as unknown as Record<symbol, unknown>;
  delete g[Symbol.for("foxtrail-agent-trail.state")];
}
