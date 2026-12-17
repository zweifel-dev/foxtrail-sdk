/**
 * foxtrail-sdk: send agent runs to Foxtrail.
 *
 * ```ts
 * import { start } from "foxtrail-sdk";
 * await start(); // reads FOXTRAIL_URL and FOXTRAIL_TOKEN
 * ```
 *
 * or with no code change: `node --import foxtrail-sdk/register agent.js`.
 */
import type { SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { ensureCore, flushCore, shutdownCore, startCore, state } from "./core.js";
import { debug } from "./log.js";
import { NOOP_PROCESSOR } from "./processor.js";
import type { StartOptions } from "./settings.js";

export type { StartOptions } from "./settings.js";
export type { Refs } from "./vcs.js";
export { VERSION } from "./version.js";

/**
 * Start sending agent telemetry to Foxtrail. Safe to call more than once
 * (later calls may only change `agent`, `step` and `autonomous`). Never
 * throws; without FOXTRAIL_URL and FOXTRAIL_TOKEN it does nothing but print
 * one warning.
 *
 * The promise resolves once installed frameworks are switched on (the AI
 * SDK's telemetry integration, OpenInference bridges). Await it before
 * the first agent run to capture the entire trace. It never rejects.
 */
export function start(options: StartOptions = {}): Promise<void> {
  return startCore(options);
}

/** Send what is queued and stop. Call it before `process.exit()`. Never rejects. */
export function shutdown(): Promise<void> {
  return shutdownCore();
}

/** Send what is queued now. Never rejects. */
export function flush(): Promise<void> {
  return flushCore();
}

/**
 * Foxtrail's span processor, for a tracer provider the team builds itself
 * (OpenTelemetry JS SDK 2.x and 3.x providers cannot be joined from outside):
 *
 * ```ts
 * new NodeTracerProvider({ spanProcessors: [yourExporterProcessor, foxtrailSpanProcessor()] })
 * ```
 *
 * Takes the same options as `start()`. Without settings it returns a
 * processor that does nothing.
 */
export function foxtrailSpanProcessor(options: StartOptions = {}): SpanProcessor {
  try {
    const core = ensureCore(options);
    if (!core) return NOOP_PROCESSOR;
    state().handedOut = true;
    return core.processor;
  } catch (e) {
    debug("foxtrailSpanProcessor failed", e);
    return NOOP_PROCESSOR;
  }
}
