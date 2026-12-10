/**
 * Getting Foxtrail's span processor onto the tracer provider.
 *
 * - No global provider yet: create one (`BasicTracerProvider` with
 *   `spanProcessors: [ours]`), register it globally with an
 *   AsyncLocalStorage context manager and the W3C trace-context and baggage
 *   propagators (each only if none is set). Frameworks look their tracer up
 *   through the global API, so they find it even when constructed earlier.
 * - A provider exists and has `addSpanProcessor` (OpenTelemetry JS SDK 1.x):
 *   add ours to it. The team's processors and exporters are unchanged.
 * - A provider exists without it (SDK 2.x and 3.x, Datadog, ADOT): it cannot
 *   be joined from outside. Nothing changes; with FOXTRAIL_DEBUG=1 the
 *   package says so, and the team adds `foxtrailSpanProcessor()` to the
 *   `spanProcessors` list of the provider they build.
 */
import { context, propagation, ProxyTracerProvider, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator } from "@opentelemetry/core";
import { defaultResource, detectResources, envDetector, resourceFromAttributes } from "@opentelemetry/resources";
import { BasicTracerProvider, type SpanProcessor } from "@opentelemetry/sdk-trace-base";
import type { Attributes } from "@opentelemetry/api";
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

export function attach(processor: SpanProcessor, resourceAttributes: Attributes): Attached {
  const existing = globalProvider();
  if (!existing) {
    const provider = new BasicTracerProvider({ resource: providerResource(resourceAttributes), spanProcessors: [processor] });
    if (trace.setGlobalTracerProvider(provider)) {
      try {
        context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
      } catch {
        // one is set already
      }
      try {
        propagation.setGlobalPropagator(
          new CompositePropagator({ propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()] }),
        );
      } catch {
        // one is set already
      }
      debug("registered a tracer provider that sends to Foxtrail");
      return { mode: "registered", provider };
    }
    void provider.shutdown().catch(() => undefined);
  }
  const current = existing ?? globalProvider();
  const add = (current as { addSpanProcessor?: (p: SpanProcessor) => void } | undefined)?.addSpanProcessor;
  if (current && typeof add === "function") {
    add.call(current, processor);
    debug("added Foxtrail's span processor to the existing tracer provider");
    return { mode: "added" };
  }
  debug(MANUAL_HINT);
  return { mode: "manual" };
}
