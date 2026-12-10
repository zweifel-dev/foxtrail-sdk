import { context, propagation, trace } from "@opentelemetry/api";
import { BasicTracerProvider, type SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { _resetForTests, state } from "../src/core.js";
import { foxtrailSpanProcessor, shutdown, start } from "../src/index.js";
import { FoxtrailSpanProcessor } from "../src/processor.js";
import { globalProvider } from "../src/provider.js";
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
    expect(globalProvider()).toBeInstanceOf(BasicTracerProvider);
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
});
