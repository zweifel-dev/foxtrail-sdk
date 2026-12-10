import { SpanStatusCode, trace } from "@opentelemetry/api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Capture, startCapture } from "./helpers/capture.js";
import { makeRepo } from "./helpers/fixtures.js";

let cap: Capture;
let repo: { dir: string; head: string };

beforeAll(async () => {
  cap = await startCapture();
  repo = makeRepo("feature/orders");
  process.env.FOXTRAIL_URL = `${cap.url}/`;
  process.env.FOXTRAIL_TOKEN = "ftk_test_123";
  process.env.FOXTRAIL_REPO_PATH = repo.dir;
  process.env.OTEL_EXPORTER_OTLP_HEADERS = "x-honeycomb-team=team-secret";
});

afterAll(async () => {
  await cap.close();
});

describe("start() with no provider registered", () => {
  it("registers a provider and sends cleaned agent spans with gzip and the bearer token", async () => {
    const { start, shutdown } = await import("../src/index.js");
    const ready = start({ agent: "orders-agent", step: "review" });
    expect(ready).toBeInstanceOf(Promise);
    await ready;
    // idempotent
    await start();

    const tracer = trace.getTracer("demo-framework", "1.2.3");
    tracer.startActiveSpan("invoke_agent orders", (agent) => {
      agent.setAttribute("gen_ai.operation.name", "invoke_agent");
      agent.setAttribute("gen_ai.agent.name", "orders");
      agent.setAttribute("gen_ai.input.messages", "SECRET PROMPT");
      tracer.startActiveSpan("execute_tool lookup", (tool) => {
        tool.setAttribute("gen_ai.operation.name", "execute_tool");
        tool.setAttribute("gen_ai.tool.name", "lookup");
        tool.setAttribute("gen_ai.tool.call.arguments", '{"order":"A-1"}');
        tool.recordException(new TypeError("customer 42 has no orders"));
        tool.setStatus({ code: SpanStatusCode.ERROR, message: "customer 42 has no orders" });
        tool.end();
      });
      agent.end();
    });
    tracer.startActiveSpan("GET /orders/42", (web) => {
      web.setAttribute("http.route", "/orders/:id");
      web.end();
    });
    await shutdown();

    const spans = await cap.waitFor((s) => s.length >= 2);
    expect(spans.map((s) => s.name).sort()).toEqual(["execute_tool lookup", "invoke_agent orders"]);
    const req = cap.requests.find((r) => r.path === "/api/otel/v1/traces")!;
    expect(req.headers.authorization).toBe("Bearer ftk_test_123");
    expect(req.headers["content-encoding"]).toBe("gzip");
    expect(req.headers["content-type"]).toBe("application/x-protobuf");
    expect(req.headers["x-honeycomb-team"]).toBeUndefined();

    const agent = spans.find((s) => s.name === "invoke_agent orders")!;
    const tool = spans.find((s) => s.name === "execute_tool lookup")!;
    expect(tool.parentSpanId).toBe(agent.spanId);
    expect(tool.traceId).toBe(agent.traceId);
    expect(agent.attributes).toEqual({
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "orders",
      "vcs.ref.head.revision": repo.head,
      "vcs.ref.head.name": "feature/orders",
    });
    expect(tool.attributes["error.type"]).toBe("TypeError");
    expect(tool.attributes["gen_ai.tool.call.arguments"]).toBeUndefined();
    expect(tool.statusCode).toBe(2);
    expect(tool.statusMessage).toBe("");
    expect(tool.events).toBe(0);
    expect(agent.resource).toMatchObject({
      "service.name": "orders-agent",
      "telemetry.distro.name": "foxtrail-agent-trail",
      "foxtrail.agent": "orders-agent",
      "foxtrail.step": "review",
      "foxtrail.autonomous": true,
      "vcs.repository.url.full": "https://github.com/acme/orders.git",
      "vcs.ref.head.name": "feature/orders",
    });
    expect(JSON.stringify(agent.resource)).not.toContain("s3cret");
    expect(agent.scope).toEqual({ name: "demo-framework", version: "1.2.3" });
    expect(cap.bodies()).not.toContain("SECRET");
    expect(cap.bodies()).not.toContain("customer 42");
    expect(cap.bodies()).not.toContain("/orders/");
    expect(cap.bodies()).not.toContain("s3cret");
  });
});
