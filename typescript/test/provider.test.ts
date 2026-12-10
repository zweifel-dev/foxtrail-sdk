import { context, propagation, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { BasicTracerProvider, SimpleSpanProcessor, type SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { _resetForTests, state } from "../src/core.js";
import { foxtrailSpanProcessor, shutdown, start } from "../src/index.js";
import { FoxtrailSpanProcessor } from "../src/processor.js";
import { globalProvider, Handover } from "../src/provider.js";
import { type Capture, startCapture } from "./helpers/capture.js";

let cap: Capture;

beforeAll(async () => {
  cap = await startCapture();
  process.env.FOXTRAIL_URL = cap.url;
  process.env.FOXTRAIL_TOKEN = "tok";
});
afterAll(() => cap.close());
afterEach(() => {
  trace.disable();
  context.disable();
  propagation.disable();
  _resetForTests();
  delete process.env.FOXTRAIL_DEBUG;
  cap.requests.length = 0;
});

describe("provider attach rules", () => {
  it("registers its own provider, context manager and W3C propagator when none exists", async () => {
    expect(globalProvider()).toBeUndefined();
    await start();
    expect(state().attached).toBe("registered");
    expect(globalProvider()).toBeInstanceOf(Handover);
    expect((globalProvider() as Handover).target).toBe(state().provider);
    expect(state().provider).toBeInstanceOf(BasicTracerProvider);
    const tracer = trace.getTracer("t");
    await tracer.startActiveSpan("invoke_agent a", async (span) => {
      await new Promise((r) => setTimeout(r, 1));
      // AsyncLocalStorage keeps the span active across awaits
      expect(trace.getActiveSpan()).toBe(span);
      const carrier: Record<string, string> = {};
      propagation.inject(context.active(), carrier);
      expect(carrier.traceparent).toMatch(new RegExp(`^00-${span.spanContext().traceId}-`));
      span.end();
    });
  });

  it("adds its processor to an SDK 1.x provider (addSpanProcessor)", async () => {
    const added: SpanProcessor[] = [];
    const team = new BasicTracerProvider();
    const legacy = Object.assign(Object.create(team), { addSpanProcessor: (p: SpanProcessor) => added.push(p) });
    trace.setGlobalTracerProvider(legacy);
    await start();
    expect(state().attached).toBe("added");
    expect(added).toHaveLength(1);
    expect(added[0]).toBeInstanceOf(FoxtrailSpanProcessor);
    expect(globalProvider()).toBe(legacy);
  });

  it("leaves an SDK 2.x provider alone and says so only in debug mode", async () => {
    const team = new BasicTracerProvider();
    trace.setGlobalTracerProvider(team);
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await start();
    expect(state().attached).toBe("manual");
    expect(globalProvider()).toBe(team);
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();

    _resetForTests();
    process.env.FOXTRAIL_DEBUG = "1";
    const write2 = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await start();
    const said = write2.mock.calls.map((c) => String(c[0])).join("");
    write2.mockRestore();
    expect(said).toContain("foxtrailSpanProcessor()");
  });

  it("foxtrailSpanProcessor() joins a provider the team builds (the one line)", async () => {
    const processor = foxtrailSpanProcessor({ agent: "billing" });
    const team = new BasicTracerProvider({ spanProcessors: [processor] });
    trace.setGlobalTracerProvider(team);
    await start(); // finds the processor handed out: does not attach again
    expect(state().attached).toBe("manual");
    expect(globalProvider()).toBe(team);
    expect(foxtrailSpanProcessor()).toBe(processor);
    trace.getTracer("x").startSpan("invoke_agent billing", { attributes: { "gen_ai.operation.name": "invoke_agent" } }).end();
    await shutdown();
    const spans = await cap.waitFor((s) => s.length === 1);
    expect(spans[0].resource["foxtrail.agent"]).toBe("billing");
  });

  it("hands out a processor that does nothing when not configured", async () => {
    const url = process.env.FOXTRAIL_URL;
    delete process.env.FOXTRAIL_URL;
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const p = foxtrailSpanProcessor();
    write.mockRestore();
    process.env.FOXTRAIL_URL = url;
    expect(p).not.toBeInstanceOf(FoxtrailSpanProcessor);
    expect(() => p.onEnd({} as never)).not.toThrow();
    await expect(p.forceFlush()).resolves.toBeUndefined();
  });

  it("a later start() may name the agent and step", async () => {
    await start();
    await start({ agent: "late-name", step: "s2", autonomous: false });
    trace.getTracer("x").startSpan("chat", { attributes: { "gen_ai.operation.name": "chat" } }).end();
    await shutdown();
    const spans = await cap.waitFor((s) => s.length === 1);
    expect(spans[0].resource).toMatchObject({ "foxtrail.agent": "late-name", "foxtrail.step": "s2", "foxtrail.autonomous": false });
  });

  describe("the program registers its own provider after start()", () => {
    const fakeExporter = () => {
      const got: string[] = [];
      return {
        got,
        exporter: {
          export: (spans: { name: string }[], done: (r: { code: number }) => void) => {
            got.push(...spans.map((x) => x.name));
            done({ code: 0 });
          },
          shutdown: async () => undefined,
        },
      };
    };

    it("its provider takes over; tracers handed out earlier follow it", async () => {
      await start();
      expect(state().attached).toBe("registered");
      const early = trace.getTracer("early"); // a framework that looked its tracer up first
      const { got, exporter } = fakeExporter();
      const team = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter as never)] });
      expect(trace.setGlobalTracerProvider(team)).toBe(true);
      expect(globalProvider()).toBe(team);
      expect(state().attached).toBe("manual"); // an SDK 2.x provider: the team adds the one line
      early.startSpan("invoke_agent orders").end();
      await team.forceFlush();
      expect(got).toEqual(["invoke_agent orders"]);
    });

    it("the program's context manager and propagator replace ours", async () => {
      await start();
      const theirs = new AsyncLocalStorageContextManager().enable();
      expect(context.setGlobalContextManager(theirs)).toBe(true);
      const fields = ["x-acme-trace"];
      const propagator = { inject: () => undefined, extract: (c: unknown) => c, fields: () => fields };
      expect(propagation.setGlobalPropagator(propagator as never)).toBe(true);
      expect(propagation.fields()).toEqual(fields);
      // a third registration is refused as usual
      expect(propagation.setGlobalPropagator(propagator as never)).toBe(false);
    });

    it("an SDK 1.x provider registered later gets Foxtrail added", async () => {
      await start();
      const added: SpanProcessor[] = [];
      const legacy = Object.assign(Object.create(new BasicTracerProvider()), { addSpanProcessor: (p: SpanProcessor) => added.push(p) });
      trace.setGlobalTracerProvider(legacy);
      expect(state().attached).toBe("added");
      expect(added[0]).toBeInstanceOf(FoxtrailSpanProcessor);
    });

    it("a provider built with foxtrailSpanProcessor() sends to Foxtrail once", async () => {
      await start();
      const team = new BasicTracerProvider({ spanProcessors: [foxtrailSpanProcessor()] });
      trace.setGlobalTracerProvider(team);
      expect(state().attached).toBe("manual");
      trace.getTracer("x").startSpan("invoke_agent orders", { attributes: { "gen_ai.operation.name": "invoke_agent" } }).end();
      await shutdown();
      const spans = await cap.waitFor((s) => s.length >= 1);
      await new Promise((r) => setTimeout(r, 100));
      expect(cap.spans()).toHaveLength(1);
      expect(spans[0].name).toBe("invoke_agent orders");
    });
  });
});
