/**
 * `foxtrail.refs` records: the commits a Claude Code session made.
 *
 * A span named `foxtrail.refs`, kind INTERNAL, zero duration, in a trace of
 * its own, with `foxtrail.harness=claude_code`, `session.id`,
 * `vcs.ref.head.revision` and `vcs.ref.head.name`. Sent when the checkout's
 * head or branch moves during a session, and once when it ends. Built here
 * and queued on the package's own batch processor only: it never goes
 * through the global tracer, so the team's other backends never see it.
 */
import { type Attributes, type HrTime, SpanKind, SpanStatusCode, TraceFlags } from "@opentelemetry/api";
import type { ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { randomBytes } from "node:crypto";
import { clip } from "./allowlist.js";
import { makeSpan } from "./processor.js";
import type { PlainResource } from "./resource.js";
import type { Reader, Refs } from "./vcs.js";
import { DISTRO_NAME, VERSION } from "./version.js";

export const REFS_NAME = "foxtrail.refs";
export const HARNESS = "claude_code";
const SCOPE = { name: DISTRO_NAME, version: VERSION };

function randomHex(bytes: number): string {
  for (;;) {
    const v = randomBytes(bytes).toString("hex");
    if (/[^0]/.test(v)) return v;
  }
}

export function hrNow(): HrTime {
  const ms = Date.now();
  return [Math.floor(ms / 1000), (ms % 1000) * 1e6];
}

/** A span of the package's own (refs record or check), in a trace of its own. */
export function ownRecord(name: string, attributes: Attributes, resource: PlainResource, at: HrTime = hrNow()): ReadableSpan {
  return makeSpan({
    name,
    kind: SpanKind.INTERNAL,
    context: { traceId: randomHex(16), spanId: randomHex(8), traceFlags: TraceFlags.SAMPLED },
    start: at,
    end: at,
    duration: [0, 0],
    statusCode: SpanStatusCode.UNSET,
    attributes,
    resource,
    scope: SCOPE,
  });
}

export function refsRecord(sessionId: string, refs: Refs, resource: PlainResource, at?: HrTime): ReadableSpan {
  const attrs: Attributes = { "foxtrail.harness": HARNESS, "session.id": clip(String(sessionId)) };
  if (refs.head) attrs["vcs.ref.head.revision"] = refs.head;
  if (refs.branch) attrs["vcs.ref.head.name"] = clip(refs.branch);
  if (refs.repositoryUrl) attrs["vcs.repository.url.full"] = refs.repositoryUrl;
  return ownRecord(REFS_NAME, attrs, resource, at);
}

/**
 * Remembers the last head and branch reported per session and sends a
 * record when they move (`moved`) or when the session ends (`ended`).
 */
export class Watcher {
  private readonly seen = new Map<string, string>();
  private readonly paths = new Map<string, string | undefined>();

  constructor(
    private readonly sendRecord: (span: ReadableSpan) => void,
    private readonly resource: () => PlainResource,
    private readonly readerFor: (path?: string) => Reader,
  ) {}

  private key(refs: Refs): string {
    return `${refs.head ?? ""}\u0000${refs.branch ?? ""}`;
  }

  /** Start watching a session; its starting head is the baseline. */
  begin(sessionId: string, path?: string): void {
    if (!sessionId) return;
    if (this.seen.has(sessionId)) {
      if (path) this.paths.set(sessionId, path);
      return;
    }
    this.paths.set(sessionId, path);
    this.seen.set(sessionId, this.key(this.readerFor(path).refs()));
  }

  /** Send a record when the head or branch differs from the last one. */
  moved(sessionId: string): boolean {
    if (!sessionId) return false;
    if (!this.seen.has(sessionId)) this.begin(sessionId);
    const refs = this.readerFor(this.paths.get(sessionId)).refs();
    const now = this.key(refs);
    if (this.seen.get(sessionId) === now) return false;
    this.seen.set(sessionId, now);
    if (refs.head || refs.branch) {
      this.sendRecord(refsRecord(sessionId, refs, this.resource()));
      return true;
    }
    return false;
  }

  ended(sessionId: string): void {
    if (!sessionId) return;
    if (!this.seen.has(sessionId)) this.begin(sessionId);
    const refs = this.readerFor(this.paths.get(sessionId)).refs();
    this.seen.set(sessionId, this.key(refs));
    if (refs.head || refs.branch) this.sendRecord(refsRecord(sessionId, refs, this.resource()));
  }

  sessions(): string[] {
    return [...this.seen.keys()];
  }
}
