/**
 * `FoxtrailSpanProcessor`: Foxtrail's copy of each agent span.
 *
 * `onEnd` builds a new ReadableSpan-compatible object with only what the
 * allowlist names (see allowlist.ts) and hands it to the package's own
 * batch processor. The original span, and every other processor and
 * exporter on the provider, are untouched.
 *
 * The copy has: name (fixed for OpenInference and LangSmith), kind, trace, span and parent
 * ids, start and end, the status code (never its description), no events,
 * no links, the allowlisted attributes (text cut to 200 characters), the
 * head commit and branch read when the span ended, `error.type` from the
 * exception's class name when the span failed without one, and LangSmith's
 * cache token counts. The resource is merged as resource.ts says.
 *
 * Works with OpenTelemetry JS SDK 1.x spans (`parentSpanId`,
 * `instrumentationLibrary`) and 2.x/3.x spans (`parentSpanContext`,
 * `instrumentationScope`). Nothing here may throw into the framework that
 * ended the span.
 */
import { type Attributes, type HrTime, type SpanContext, SpanKind, SpanStatusCode, TraceFlags } from "@opentelemetry/api";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { LANGSMITH_USAGE, clip, filterAttributes, isAgentSpan } from "./allowlist.js";
import { debug } from "./log.js";
import type { PlainResource, Resources } from "./resource.js";
import type { Refs } from "./vcs.js";

const CLASS_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;

interface Scope {
  name: string;
  version?: string;
}

/** The fields of a finished span the copy reads, in any SDK version's shape. */
interface AnySpan {
  name?: unknown;
  kind?: unknown;
  spanContext?: () => SpanContext;
  parentSpanContext?: SpanContext;
  parentSpanId?: string;
  startTime?: HrTime;
  endTime?: HrTime;
  duration?: HrTime;
  status?: { code?: number };
  attributes?: Attributes;
  events?: { name?: string; attributes?: Attributes }[];
  resource?: unknown;
  instrumentationScope?: Scope;
  instrumentationLibrary?: Scope;
}

/** The class name of the span's recorded exception (never its message). */
export function errorTypeFromEvents(events: AnySpan["events"]): string | undefined {
  for (const event of events ?? []) {
    if (event?.name !== "exception") continue;
    const raw = event.attributes?.["exception.type"];
    if (typeof raw === "string") {
      const v = raw.trim();
      if (CLASS_NAME.test(v)) return clip(v.slice(v.lastIndexOf(".") + 1));
    }
  }
  return undefined;
}

/** Cache token counts from LangSmith's `usage_metadata` JSON. */
export function langsmithCacheTokens(raw: unknown): Attributes {
  const out: Attributes = {};
  try {
    const usage = typeof raw === "string" ? JSON.parse(raw) : raw;
    const details = (usage && typeof usage === "object" ? usage.input_token_details : undefined) ?? {};
    const read = details.cache_read;
    const made = details.cache_creation;
    if (typeof read === "number" && Number.isFinite(read)) out["gen_ai.usage.cache_read.input_tokens"] = Math.trunc(read);
    if (typeof made === "number" && Number.isFinite(made)) out["gen_ai.usage.cache_creation.input_tokens"] = Math.trunc(made);
  } catch {
    // not JSON: nothing to read
  }
  return out;
}

const ZERO: HrTime = [0, 0];

function hr(value: unknown): HrTime {
  return Array.isArray(value) && value.length === 2 ? [Number(value[0]) || 0, Number(value[1]) || 0] : ZERO;
}

function plainContext(ctx: SpanContext | undefined): SpanContext | undefined {
  if (!ctx || typeof ctx.traceId !== "string" || typeof ctx.spanId !== "string") return undefined;
  const out: SpanContext = { traceId: ctx.traceId, spanId: ctx.spanId, traceFlags: ctx.traceFlags ?? TraceFlags.SAMPLED };
  if (ctx.isRemote !== undefined) out.isRemote = ctx.isRemote;
  return out;
}

/** A ReadableSpan made from plain values (copies and the package's own records). */
export function makeSpan(fields: {
  name: string;
  kind: SpanKind;
  context: SpanContext;
  parent?: SpanContext;
  start: HrTime;
  end: HrTime;
  duration?: HrTime;
  statusCode: SpanStatusCode;
  attributes: Attributes;
  resource: PlainResource;
  scope: Scope;
}): ReadableSpan {
  const ctx = fields.context;
  const duration = fields.duration ?? diff(fields.start, fields.end);
  const span = {
    name: fields.name,
    kind: fields.kind,
    spanContext: () => ctx,
    parentSpanContext: fields.parent,
    startTime: fields.start,
    endTime: fields.end,
    duration,
    status: { code: fields.statusCode },
    attributes: fields.attributes,
    links: [],
    events: [],
    ended: true,
    resource: fields.resource,
    instrumentationScope: fields.scope,
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
  return span as unknown as ReadableSpan;
}

function diff(a: HrTime, b: HrTime): HrTime {
  let s = b[0] - a[0];
  let ns = b[1] - a[1];
  if (ns < 0) {
    s -= 1;
    ns += 1e9;
  }
  return s < 0 ? ZERO : [s, ns];
}

/** Copies agent spans, cleaned, to Foxtrail's own batch processor. */
export class FoxtrailSpanProcessor implements SpanProcessor {
  private closed = false;
  private readonly scopes = new Map<string, Scope>();
  /** Spans queued since the last flush (for the exit flush). */
  pending = 0;

  constructor(
    readonly batch: SpanProcessor,
    readonly resources: Resources,
    private readonly refs: () => Refs,
  ) {}

  onStart(): void {}

  private scope(source: Scope | undefined): Scope {
    const name = typeof source?.name === "string" ? clip(source.name) : "unknown";
    const version = typeof source?.version === "string" ? clip(source.version) : undefined;
    const key = `${name}@${version ?? ""}`;
    let found = this.scopes.get(key);
    if (!found) {
      found = version ? { name, version } : { name };
      if (this.scopes.size > 256) this.scopes.clear();
      this.scopes.set(key, found);
    }
    return found;
  }

  /** Foxtrail's copy of `span`, or undefined when it is not an agent span. */
  copy(input: ReadableSpan): ReadableSpan | undefined {
    const span = input as unknown as AnySpan;
    const source = span.attributes ?? {};
    if (!isAgentSpan(source)) return undefined;
    const ctx = plainContext(span.spanContext?.());
    if (!ctx) return undefined;
    const attributes = filterAttributes(source);
    const code = span.status?.code === SpanStatusCode.ERROR ? SpanStatusCode.ERROR : span.status?.code === SpanStatusCode.OK ? SpanStatusCode.OK : SpanStatusCode.UNSET;
    if (code === SpanStatusCode.ERROR && attributes["error.type"] === undefined) {
      const found = errorTypeFromEvents(span.events);
      if (found) attributes["error.type"] = found;
    }
    if (LANGSMITH_USAGE in source) {
      for (const [k, v] of Object.entries(langsmithCacheTokens(source[LANGSMITH_USAGE]))) {
        if (attributes[k] === undefined) attributes[k] = v;
      }
    }
    const refs = this.refs();
    if (refs.head) attributes["vcs.ref.head.revision"] = refs.head;
    if (refs.branch) attributes["vcs.ref.head.name"] = clip(refs.branch);
    let parent = plainContext(span.parentSpanContext);
    if (!parent && typeof span.parentSpanId === "string" && span.parentSpanId) {
      parent = { traceId: ctx.traceId, spanId: span.parentSpanId, traceFlags: ctx.traceFlags };
    }
    const kind = typeof span.kind === "number" && span.kind >= 0 && span.kind <= 4 ? (span.kind as SpanKind) : SpanKind.INTERNAL;
    // Some framework titles interpolate a task description or customer input.
    const hideTitle = "openinference.span.kind" in source || "langsmith.span.kind" in source;
    return makeSpan({
      name: hideTitle ? "framework.span" : clip(typeof span.name === "string" ? span.name : ""),
      kind,
      context: ctx,
      parent,
      start: hr(span.startTime),
      end: hr(span.endTime),
      duration: span.duration ? hr(span.duration) : undefined,
      statusCode: code,
      attributes,
      resource: this.resources.forCopy(span.resource),
      scope: this.scope(span.instrumentationScope ?? span.instrumentationLibrary),
    });
  }

  onEnd(span: ReadableSpan): void {
    if (this.closed) return;
    try {
      const found = this.copy(span);
      if (found) {
        this.batch.onEnd(found);
        this.pending++;
      }
    } catch (e) {
      debug("span copy skipped", e);
    }
  }

  /** Queue a span the package built itself (refs records). */
  send(span: ReadableSpan): void {
    if (this.closed) return;
    try {
      this.batch.onEnd(span);
      this.pending++;
    } catch (e) {
      debug("record skipped", e);
    }
  }

  async forceFlush(): Promise<void> {
    if (this.closed) return;
    this.pending = 0;
    try {
      await this.batch.forceFlush();
    } catch (e) {
      debug("flush failed", e);
    }
  }

  async shutdown(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.batch.shutdown();
    } catch (e) {
      debug("shutdown failed", e);
    }
  }
}

/** A processor that does nothing, handed out when the package is off. */
export const NOOP_PROCESSOR: SpanProcessor = {
  onStart() {},
  onEnd() {},
  forceFlush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
};
