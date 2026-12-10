/**
 * Getting Foxtrail's span processor onto the tracer provider.
 *
 * - No global provider yet: create one (`BasicTracerProvider` with
 *   `spanProcessors: [ours]`), register it globally (behind a `Handover`) with an
 *   AsyncLocalStorage context manager and the W3C trace-context and baggage
 *   propagators (each only if none is set). Frameworks look their tracer up
 *   through the global API, so they find it even when constructed earlier.
 * - A provider exists and has `addSpanProcessor` (OpenTelemetry JS SDK 1.x):
 *   add ours to it. The team's processors and exporters are unchanged.
 * - A provider exists without it (SDK 2.x and 3.x, Datadog, ADOT): it cannot
 *   be joined from outside. Nothing changes; with FOXTRAIL_DEBUG=1 the
 *   package says so, and the team adds `foxtrailSpanProcessor()` to the
 *   `spanProcessors` list of the provider they build.
 *
 * When the package registered its own provider and the program registers one
 * later (the register entry and `foxtrail-trail run` load before the
 * program's own setup), the program's provider, context manager and
 * propagator take over as if the package had not been there, and the
 * package then joins the new provider by the rules above. Without this the
 * OpenTelemetry API would refuse the second registration and the team's
 * exporters would get nothing.
 */
import { context, propagation, ProxyTracerProvider, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator } from "@opentelemetry/core";
import { defaultResource, detectResources, envDetector, resourceFromAttributes } from "@opentelemetry/resources";
import { BasicTracerProvider, type SpanProcessor } from "@opentelemetry/sdk-trace-base";
import type { Attributes, Tracer, TracerOptions, TracerProvider } from "@opentelemetry/api";
import { debug } from "./log.js";
import { usableServiceName } from "./resource.js";

export type AttachMode = "registered" | "added" | "manual";

export const MANUAL_HINT =
  "another OpenTelemetry tracer provider is already registered and cannot be joined from outside. " +
  "Add Foxtrail to it: new NodeTracerProvider({ spanProcessors: [...yours, foxtrailSpanProcessor()] }).";

/** The provider behind the global API, or undefined when none is registered. */
export function globalProvider(): object | undefined {
  try {
    const proxy = trace.getTracerProvider() as unknown as { getDelegate?: () => unknown };
    const delegate = typeof proxy.getDelegate === "function" ? proxy.getDelegate() : proxy;
    if (!delegate || typeof delegate !== "object") return undefined;
    const noop = new ProxyTracerProvider().getDelegate();
    if (delegate === noop) return undefined;
    if ((delegate as object).constructor?.name === "NoopTracerProvider") return undefined;
    return delegate as object;
  } catch {
    return undefined;
  }
}

function providerResource(ours: Attributes) {
  let base;
  try {
    base = defaultResource().merge(detectResources({ detectors: [envDetector] }));
  } catch {
    base = defaultResource();
  }
  let name: unknown;
  try {
    name = base.attributes["service.name"];
  } catch {
    name = undefined;
  }
  const attrs = { ...ours };
  const own = usableServiceName(name);
  if (own) attrs["service.name"] = own;
  return base.merge(resourceFromAttributes(attrs));
}

export interface Attached {
  mode: AttachMode;
  /** The provider the package created, when it did. */
  provider?: BasicTracerProvider;
}

/** Join a provider that exists: add the processor (SDK 1.x) or say what to do. */
export function join(provider: object | undefined, processor: SpanProcessor): AttachMode {
  const add = (provider as { addSpanProcessor?: (p: SpanProcessor) => void } | undefined)?.addSpanProcessor;
  if (provider && typeof add === "function") {
    add.call(provider, processor);
    debug("added Foxtrail's span processor to the existing tracer provider");
    return "added";
  }
  debug(MANUAL_HINT);
  return "manual";
}

const GIVE_WAY = Symbol.for("foxtrail-agent-trail.giveWay");
type Patched = Record<PropertyKey, unknown>;

/** Undo the give-way patches (tests, and once the program has taken over). */
export function restoreGlobals(): void {
  for (const api of [trace, context, propagation] as unknown as Patched[]) {
    const undo = api[GIVE_WAY] as (() => void) | undefined;
    if (typeof undo === "function") undo();
  }
}

/** Patch `method` on one of the API singletons so a later registration replaces ours. */
function patch(api: Patched, method: string, replace: (value: unknown, original: (v: unknown) => boolean) => boolean): void {
  if (api[GIVE_WAY]) return;
  const hadOwn = Object.prototype.hasOwnProperty.call(api, method);
  const before = api[method];
  const original = (before as (v: unknown) => boolean).bind(api);
  const undo = () => {
    if (hadOwn) api[method] = before;
    else delete api[method];
    delete api[GIVE_WAY];
  };
  api[method] = (value: unknown) => {
    undo();
    try {
      return replace(value, original);
    } catch {
      return original(value);
    }
  };
  api[GIVE_WAY] = undo;
}

/**
 * What the package registers globally: a provider that hands each call to a
 * target, our BasicTracerProvider until the program registers its own. So a
 * tracer a framework looked up early follows the program's provider too.
 */
export class Handover implements TracerProvider {
  constructor(public target: TracerProvider) {}

  getTracer(name: string, version?: string, options?: TracerOptions): Tracer {
    let cached: { from: TracerProvider; tracer: Tracer } | undefined;
    const current = (): Tracer => {
      if (!cached || cached.from !== this.target) cached = { from: this.target, tracer: this.target.getTracer(name, version, options) };
      return cached.tracer;
    };
    return {
      startSpan: (...args: Parameters<Tracer["startSpan"]>) => current().startSpan(...args),
      startActiveSpan: ((...args: unknown[]) => (current().startActiveSpan as (...a: unknown[]) => unknown)(...args)) as Tracer["startActiveSpan"],
    };
  }

  forceFlush(): Promise<void> {
    const t = this.target as { forceFlush?: () => Promise<void> };
    return typeof t.forceFlush === "function" ? t.forceFlush() : Promise.resolve();
  }
}

/**
 * After registering our provider: let the program's own provider, context
 * manager and propagator replace ours, once, instead of being refused.
 */
function giveWay(ours: Handover, ownContext: boolean, ownPropagator: boolean, onTakeOver: (theirs: object) => void): void {
  patch(trace as unknown as Patched, "setGlobalTracerProvider", (theirs, original) => {
    const proxy = trace.getTracerProvider() as unknown as { getDelegate?: () => unknown; setDelegate?: (p: unknown) => void };
    if (!theirs || theirs === ours || typeof proxy.setDelegate !== "function" || proxy.getDelegate?.() !== ours) {
      return original(theirs);
    }
    // Tracers handed out earlier hold `ours`: point it at theirs. New lookups go straight to theirs.
    ours.target = theirs as TracerProvider;
    proxy.setDelegate(theirs);
    debug("the program registered its own tracer provider: it takes over");
    try {
      onTakeOver(theirs as object);
    } catch {
      // never break the program's setup
    }
    return true;
  });
  if (ownContext) {
    patch(context as unknown as Patched, "setGlobalContextManager", (theirs, original) => {
      context.disable();
      return original(theirs);
    });
  }
  if (ownPropagator) {
    patch(propagation as unknown as Patched, "setGlobalPropagator", (theirs, original) => {
      propagation.disable();
      return original(theirs);
    });
  }
}

/**
 * Attach the processor by the rules above. `onTakeOver` runs when the program
 * registers its own provider after ours; by default the processor joins it.
 */
export function attach(
  processor: SpanProcessor,
  resourceAttributes: Attributes,
  onTakeOver: (theirs: object) => void = (theirs) => void join(theirs, processor),
): Attached {
  const existing = globalProvider();
  if (!existing) {
    const provider = new BasicTracerProvider({ resource: providerResource(resourceAttributes), spanProcessors: [processor] });
    const handover = new Handover(provider);
    if (trace.setGlobalTracerProvider(handover)) {
      let ownContext = false;
      let ownPropagator = false;
      try {
        ownContext = context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
      } catch {
        // one is set already
      }
      try {
        ownPropagator = propagation.setGlobalPropagator(
          new CompositePropagator({ propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()] }),
        );
      } catch {
        // one is set already
      }
      giveWay(handover, ownContext, ownPropagator, onTakeOver);
      debug("registered a tracer provider that sends to Foxtrail");
      return { mode: "registered", provider };
    }
    void provider.shutdown().catch(() => undefined);
  }
  return { mode: join(existing ?? globalProvider(), processor) };
}
