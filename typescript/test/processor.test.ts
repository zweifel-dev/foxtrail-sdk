import { SpanKind, SpanStatusCode, context, trace } from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BasicTracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { describe, expect, it } from "vitest";
import { encodeSpans } from "../src/exporter.js";
import { FoxtrailSpanProcessor, errorTypeFromEvents, langsmithCacheTokens } from "../src/processor.js";
import { Resources } from "../src/resource.js";
import { resolveSettings } from "../src/settings.js";
import type { Refs } from "../src/vcs.js";
import { decodeTraces } from "./helpers/otlp.js";
import { Sink } from "./helpers/sink.js";
import { SURVEY, isContentKey, typed } from "./helpers/survey.js";

const HEAD = "1111111111111111111111111111111111111111";

function setup(refs: () => Refs = () => ({ head: HEAD, branch: "main", repositoryUrl: "https://github.com/acme/orders" }), teamResource?: Record<string, string>) {
  const settings = resolveSettings({ agent: "orders-agent", step: "triage", url: "https://foxtrail.example.com", token: "t" }, {});
  const resources = new Resources(settings, refs());
  const sink = new Sink();
  const processor = new FoxtrailSpanProcessor(sink, resources, refs);
  const provider = new BasicTracerProvider({
    spanProcessors: [processor],
    resource: teamResource ? resourceFromAttributes(teamResource) : undefined,
  });
  return { sink, processor, tracer: provider.getTracer("framework", "9.9.9"), provider };
}

describe("FoxtrailSpanProcessor", () => {
  it("copies an agent span with only allowlisted attributes", () => {
    const { sink, tracer } = setup();
    const span = tracer.startSpan("chat acme-model", {
      kind: SpanKind.CLIENT,
      attributes: {
        "gen_ai.operation.name": "chat",
        "gen_ai.request.model": "acme-model",
        "gen_ai.usage.input_tokens": 11,
        "gen_ai.input.messages": '[{"role":"user","content":"refund order A-1"}]',
        "user.id": "u-42",
      },
    });
    span.addEvent("gen_ai.user.message", { content: "refund order A-1" });
    span.addLink({ context: { traceId: "a".repeat(32), spanId: "b".repeat(16), traceFlags: 1 }, attributes: { x: "y" } });
    span.setStatus({ code: SpanStatusCode.OK, message: "fine" });
    span.end();
    expect(sink.spans).toHaveLength(1);
    const copy = sink.spans[0];
    expect(copy.name).toBe("chat acme-model");
    expect(copy.kind).toBe(SpanKind.CLIENT);
    expect(copy.attributes).toEqual({
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "acme-model",
      "gen_ai.usage.input_tokens": 11,
      "vcs.ref.head.revision": HEAD,
      "vcs.ref.head.name": "main",
    });
    expect(copy.events).toEqual([]);
    expect(copy.links).toEqual([]);
    expect(copy.status).toEqual({ code: SpanStatusCode.OK });
    expect(copy.spanContext().spanId).toBe(span.spanContext().spanId);
    expect(copy.startTime).toEqual((span as unknown as ReadableSpan).startTime);
    expect(copy.instrumentationScope).toEqual({ name: "framework", version: "9.9.9" });
  });

  it.each([
    { "openinference.span.kind": "AGENT", "graph.node.id": "refund-checker" },
    { "openinference.span.kind": "TOOL", "tool.name": "lookup" },
    {
      "openinference.span.kind": "LLM",
      "llm.token_count.prompt": 11,
      "llm.token_count.completion": 7,
      "llm.token_count.prompt_details.cache_read": 3,
      "llm.token_count.total": 18,
    },
    { "langsmith.span.kind": "chain", "gen_ai.operation.name": "chain", "langsmith.metadata.lc_agent_name": "refund-checker" },
  ])("replaces a task title only on the Foxtrail copy %#", (attributes) => {
    const { sink, tracer } = setup();
    const title = "Review refund for order A-1001 from customer@example.com";
    const original = tracer.startSpan(title, { attributes });
    original.end();
    const [copy] = sink.spans;
    expect((original as unknown as ReadableSpan).name).toBe(title);
    expect(copy.name).toBe("framework.span");
    expect(copy.spanContext().spanId).toBe(original.spanContext().spanId);
    expect(copy.attributes).toMatchObject(attributes);
    const body = Buffer.from(encodeSpans(sink.spans));
    expect(decodeTraces(body)[0].attributes).toMatchObject(attributes);
    expect(body.includes("customer@example.com")).toBe(false);
    expect(body.includes("A-1001")).toBe(false);
  });

  it("drops spans that belong to no agent framework", () => {
    const { sink, tracer } = setup();
    tracer.startSpan("GET /orders/42", { attributes: { "http.route": "/orders/:id" } }).end();
    tracer.startSpan("SELECT orders", { attributes: { "db.statement": "select * from orders" } }).end();
    expect(sink.spans).toHaveLength(0);
  });

  it("keeps parent ids (SDK 2.x parentSpanContext)", () => {
    const { sink, tracer } = setup();
    const parent = tracer.startSpan("invoke_agent orders", { attributes: { "gen_ai.operation.name": "invoke_agent" } });
    const ctx = trace.setSpan(context.active(), parent);
    tracer.startSpan("execute_tool lookup", { attributes: { "gen_ai.operation.name": "execute_tool" } }, ctx).end();
    parent.end();
    const [child, root] = sink.spans;
    expect(child.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(root.parentSpanContext).toBeUndefined();
  });

  it("reads SDK 1.x span shapes (parentSpanId, instrumentationLibrary)", () => {
    const { sink, processor } = setup();
    const old = {
      name: "execute_tool lookup",
      kind: 0,
      spanContext: () => ({ traceId: "c".repeat(32), spanId: "d".repeat(16), traceFlags: 1 }),
      parentSpanId: "e".repeat(16),
      startTime: [1700000000, 5],
      endTime: [1700000001, 10],
      duration: [1, 5],
      status: { code: 0 },
      attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "lookup" },
      links: [],
      events: [],
      resource: { attributes: { "service.name": "legacy-svc", "host.name": "box" } },
      instrumentationLibrary: { name: "old-lib", version: "1.0.0" },
      ended: true,
    };
    processor.onEnd(old as unknown as ReadableSpan);
    const copy = sink.spans[0];
    expect(copy.parentSpanContext).toEqual({ traceId: "c".repeat(32), spanId: "e".repeat(16), traceFlags: 1 });
    expect(copy.instrumentationScope).toEqual({ name: "old-lib", version: "1.0.0" });
    expect(copy.resource.attributes["service.name"]).toBe("legacy-svc");
    expect(copy.resource.attributes["host.name"]).toBeUndefined();
    const decoded = decodeTraces(encodeSpans([copy]));
    expect(decoded[0].parentSpanId).toBe("e".repeat(16));
  });

  it("cuts the name and text values to 200 characters", () => {
    const { sink, tracer } = setup();
    tracer.startSpan("n".repeat(500), { attributes: { "gen_ai.operation.name": "chat", "gen_ai.request.model": "m".repeat(300) } }).end();
    expect(sink.spans[0].name).toHaveLength(200);
    expect(sink.spans[0].attributes["gen_ai.request.model"]).toHaveLength(200);
  });

  it("adds error.type from the exception's class name, never its message", () => {
    const { sink, tracer } = setup();
    class WeatherServiceError extends Error {
      name = "WeatherServiceError";
    }
    const span = tracer.startSpan("execute_tool get_weather", { attributes: { "gen_ai.operation.name": "execute_tool" } });
    span.recordException(new WeatherServiceError("api key sk-123 rejected for customer 42"));
    span.setStatus({ code: SpanStatusCode.ERROR, message: "api key sk-123 rejected for customer 42" });
    span.end();
    const copy = sink.spans[0];
    expect(copy.attributes["error.type"]).toBe("WeatherServiceError");
    expect(copy.status).toEqual({ code: SpanStatusCode.ERROR });
    const body = Buffer.from(encodeSpans([copy])).toString("latin1");
    expect(body).not.toContain("sk-123");
    expect(body).not.toContain("customer 42");
  });

  it("keeps an error.type the framework set, and ignores exceptions on OK spans", () => {
    const { sink, tracer } = setup();
    const a = tracer.startSpan("execute_tool a", { attributes: { "gen_ai.operation.name": "execute_tool", "error.type": "_OTHER" } });
    a.recordException(new TypeError("x"));
    a.setStatus({ code: SpanStatusCode.ERROR });
    a.end();
    const b = tracer.startSpan("execute_tool b", { attributes: { "gen_ai.operation.name": "execute_tool" } });
    b.recordException(new TypeError("handled"));
    b.end();
    expect(sink.spans[0].attributes["error.type"]).toBe("_OTHER");
    expect(sink.spans[1].attributes["error.type"]).toBeUndefined();
  });

  it("reads only class-like exception types", () => {
    expect(errorTypeFromEvents([{ name: "exception", attributes: { "exception.type": "pkg.module.ToolError" } }])).toBe("ToolError");
    expect(errorTypeFromEvents([{ name: "exception", attributes: { "exception.type": "could not reach db at 10.0.0.1" } }])).toBeUndefined();
    expect(errorTypeFromEvents([{ name: "other", attributes: { "exception.type": "X" } }])).toBeUndefined();
    expect(errorTypeFromEvents(undefined)).toBeUndefined();
  });

  it("reads LangSmith cache tokens from usage_metadata", () => {
    expect(langsmithCacheTokens('{"input_tokens":11,"input_token_details":{"cache_read":3,"cache_creation":2}}')).toEqual({
      "gen_ai.usage.cache_read.input_tokens": 3,
      "gen_ai.usage.cache_creation.input_tokens": 2,
    });
    expect(langsmithCacheTokens("not json")).toEqual({});
    const { sink, tracer } = setup();
    tracer
      .startSpan("ChatModel", {
        attributes: {
          "langsmith.span.kind": "llm",
          "gen_ai.usage.total_tokens": 18,
          "langsmith.metadata.usage_metadata": '{"input_token_details":{"cache_read":4}}',
        },
      })
      .end();
    expect(sink.spans[0].attributes["gen_ai.usage.cache_read.input_tokens"]).toBe(4);
    expect(sink.spans[0].attributes["gen_ai.usage.total_tokens"]).toBe(18);
    expect(sink.spans[0].attributes["langsmith.metadata.usage_metadata"]).toBeUndefined();
  });

  it("reads the head at span end, so commits made during the run show", () => {
    let head = HEAD;
    const { sink, tracer } = setup(() => ({ head, branch: "main" }));
    tracer.startSpan("chat 1", { attributes: { "gen_ai.operation.name": "chat" } }).end();
    head = "2222222222222222222222222222222222222222";
    tracer.startSpan("chat 2", { attributes: { "gen_ai.operation.name": "chat" } }).end();
    expect(sink.spans.map((s) => s.attributes["vcs.ref.head.revision"])).toEqual([HEAD, head]);
  });

  it("merges Foxtrail's resource into the copy only", () => {
    const team = { "service.name": "orders-api", "host.name": "build-7.internal", "deployment.environment": "prod" };
    const { sink, tracer, provider } = setup(undefined, team);
    const span = tracer.startSpan("invoke_agent x", { attributes: { "gen_ai.operation.name": "invoke_agent" } });
    span.end();
    const copy = sink.spans[0];
    expect(copy.resource.attributes).toEqual({
      "service.name": "orders-api",
      "deployment.environment": "prod",
      "telemetry.distro.name": "foxtrail-sdk",
      "telemetry.distro.version": expect.any(String),
      "foxtrail.autonomous": true,
      "foxtrail.agent": "orders-agent",
      "foxtrail.step": "triage",
      "vcs.repository.url.full": "https://github.com/acme/orders",
      "vcs.ref.head.name": "main",
    });
    // the team's own resource is unchanged
    expect((span as unknown as ReadableSpan).resource.attributes["foxtrail.agent"]).toBeUndefined();
    expect((span as unknown as ReadableSpan).resource.attributes["host.name"]).toBe("build-7.internal");
    // one merged resource per team resource (one ResourceSpans per batch)
    tracer.startSpan("chat y", { attributes: { "gen_ai.operation.name": "chat" } }).end();
    expect(sink.spans[1].resource).toBe(copy.resource);
    void provider;
  });

  it("uses the agent name when the team's service name is the SDK default", () => {
    const { sink, tracer } = setup(undefined, { "service.name": "unknown_service:node" });
    tracer.startSpan("chat", { attributes: { "gen_ai.operation.name": "chat" } }).end();
    expect(sink.spans[0].resource.attributes["service.name"]).toBe("orders-agent");
  });

  it("never throws into the framework", () => {
    const { processor } = setup();
    const bad = [
      null,
      undefined,
      {},
      { attributes: { "gen_ai.operation.name": "chat" } },
      { attributes: { "gen_ai.operation.name": "chat" }, spanContext: () => { throw new Error("boom"); } },
      { attributes: { "gen_ai.operation.name": "chat" }, spanContext: () => ({ traceId: 1, spanId: 2 }) },
    ];
    for (const b of bad) expect(() => processor.onEnd(b as never)).not.toThrow();
    const throwing = new FoxtrailSpanProcessor(
      { onStart() {}, onEnd() { throw new Error("queue full"); }, forceFlush: async () => { throw new Error("x"); }, shutdown: async () => { throw new Error("y"); } },
      new Resources(resolveSettings({}, {}), {}),
      () => { throw new Error("vcs"); },
    );
    const { tracer } = setup();
    const span = tracer.startSpan("chat", { attributes: { "gen_ai.operation.name": "chat" } });
    span.end();
    expect(() => throwing.onEnd(span as unknown as ReadableSpan)).not.toThrow();
    return Promise.all([expect(throwing.forceFlush()).resolves.toBeUndefined(), expect(throwing.shutdown()).resolves.toBeUndefined()]);
  });

  it("sends nothing after shutdown", async () => {
    const { sink, processor, tracer } = setup();
    await processor.shutdown();
    tracer.startSpan("chat", { attributes: { "gen_ai.operation.name": "chat" } }).end();
    expect(sink.spans).toHaveLength(0);
  });

  for (const [framework, spans] of Object.entries(SURVEY)) {
    it(`${framework}: replayed through the real SDK, the encoded body holds no content`, () => {
      const { sink, tracer } = setup();
      const contentValues: string[] = [];
      for (const s of spans) {
        const attrs = Object.fromEntries(Object.entries(s.attrs).map(([k, v]) => [k, typed(v)]));
        for (const [k, v] of Object.entries(s.attrs)) if (isContentKey(k) && v.length > 12 && /[\s{"]/.test(v)) contentValues.push(v.replace(/\.\.\.$/, ""));
        const span = tracer.startSpan(s.name, { attributes: attrs });
        for (const e of s.events) span.addEvent(e, Object.fromEntries(s.eventAttrs.map((k) => [k, `event content ${k}`])));
        if (s.status.code === 2) span.setStatus({ code: SpanStatusCode.ERROR, message: s.status.message ?? "tool failed: secret detail" });
        span.end();
      }
      expect(sink.spans.length).toBeGreaterThan(0);
      const body = Buffer.from(encodeSpans(sink.spans)).toString("latin1");
      expect(body).not.toContain("event content");
      expect(body).not.toContain("secret detail");
      for (const v of contentValues) expect(body, `${framework}: ${v}`).not.toContain(v);
      for (const decoded of decodeTraces(encodeSpans(sink.spans))) {
        for (const key of Object.keys(decoded.attributes)) expect(isContentKey(key), key).toBe(false);
        expect(decoded.attributes["vcs.ref.head.revision"]).toBe(HEAD);
        expect(decoded.events).toBe(0);
      }
    });
  }
});
