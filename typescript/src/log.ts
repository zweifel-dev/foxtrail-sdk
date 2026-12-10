/**
 * The package's only output. Warnings go to stderr once each; everything
 * else is silent unless FOXTRAIL_DEBUG=1 (or `debug: true`).
 */
const PREFIX = "[foxtrail-agent-trail]";
// Shared by every copy of this module in the process (ESM and CommonJS builds).
const shared = (() => {
  const g = globalThis as unknown as Record<symbol, { debug: boolean; warned: Set<string> }>;
  const key = Symbol.for("foxtrail-agent-trail.log");
  if (!g[key]) g[key] = { debug: false, warned: new Set<string>() };
  return g[key];
})();

export function setDebug(on: boolean): void {
  shared.debug = on;
}

export function isDebug(): boolean {
  return shared.debug;
}

export function debug(message: string, error?: unknown): void {
  if (!shared.debug) return;
  try {
    const detail = error instanceof Error ? `: ${error.message}` : error ? `: ${String(error)}` : "";
    process.stderr.write(`${PREFIX} ${message}${detail}\n`);
  } catch {
    // stderr closed: nothing to do
  }
}

/** A warning shown once per process, whatever the debug setting. */
export function warnOnce(key: string, message: string): void {
  if (shared.warned.has(key)) return;
  shared.warned.add(key);
  try {
    process.stderr.write(`${PREFIX} ${message}\n`);
  } catch {
    // stderr closed: nothing to do
  }
}
