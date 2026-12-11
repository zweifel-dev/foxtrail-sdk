import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Capture, startCapture } from "./helpers/capture.js";
import { DIST, DIST_URL, runScript } from "./helpers/child.js";
import { makeRepo } from "./helpers/fixtures.js";

let cap: Capture;
let env: Record<string, string>;

beforeAll(async () => {
  cap = await startCapture();
  const repo = makeRepo("main");
  env = { FOXTRAIL_URL: cap.url, FOXTRAIL_TOKEN: "tok", FOXTRAIL_AGENT: "nightly", FOXTRAIL_REPO_PATH: repo.dir };
});
afterAll(() => cap.close());

const ESM_AGENT = `
import { createRequire } from "node:module";
const { trace } = createRequire("DISTDIR")("@opentelemetry/api");
trace.getTracer("demo").startSpan("invoke_agent LABEL", { attributes: { "gen_ai.operation.name": "invoke_agent" } }).end();
`;

describe("register entry", () => {
  it("node --import foxtrail-sdk/register (ESM)", async () => {
    const r = await runScript(ESM_AGENT.replace("LABEL", "esm"), { env, nodeArgs: ["--import", `${DIST_URL}register.js`] });
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    const spans = await cap.waitFor((s) => s.some((x) => x.name === "invoke_agent esm"));
    const span = spans.find((x) => x.name === "invoke_agent esm")!;
    expect(span.resource["foxtrail.agent"]).toBe("nightly");
    expect(span.attributes["vcs.ref.head.name"]).toBe("main");
  });

  it("node -r foxtrail-sdk/register (CommonJS)", async () => {
    const src = `const { trace } = require(require("node:path").join("DISTDIR", "../node_modules/@opentelemetry/api"));
trace.getTracer("demo").startSpan("invoke_agent cjs", { attributes: { "gen_ai.operation.name": "invoke_agent" } }).end();`;
    const r = await runScript(src, { env, ext: ".cjs", nodeArgs: ["-r", `${DIST}register.cjs`] });
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    await cap.waitFor((s) => s.some((x) => x.name === "invoke_agent cjs"));
  });

  it("ESM register plus a CommonJS start() in the same process share one exporter", async () => {
    cap.requests.length = 0;
    const src = `
import { createRequire } from "node:module";
const require = createRequire("DISTDIR");
const cjs = require("DISTDIR/index.cjs");
await cjs.start({ step: "late-step" });
const { trace } = require("@opentelemetry/api");
trace.getTracer("demo").startSpan("invoke_agent shared", { attributes: { "gen_ai.operation.name": "invoke_agent" } }).end();
await cjs.shutdown();
`;
    const r = await runScript(src, { env, nodeArgs: ["--import", `${DIST_URL}register.js`] });
    expect(r.stderr).toBe("");
    const spans = await cap.waitFor((s) => s.some((x) => x.name === "invoke_agent shared"));
    expect(spans.filter((x) => x.name === "invoke_agent shared")).toHaveLength(1);
    expect(spans[0].resource["foxtrail.step"]).toBe("late-step");
  });

  it("the app's own provider, set up after the register entry, still gets every span", async () => {
    cap.requests.length = 0;
    const src = `
import { createRequire } from "node:module";
const require = createRequire("DISTDIR");
const { trace } = require("@opentelemetry/api");
const { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } = require("@opentelemetry/sdk-trace-base");
const { foxtrailSpanProcessor, shutdown } = await import("PKGindex.js");
const early = trace.getTracer("framework"); // looked up before the app's setup
const theirs = new InMemorySpanExporter();
const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(theirs), foxtrailSpanProcessor()] });
if (!trace.setGlobalTracerProvider(provider)) throw new Error("the app's provider was refused");
early.startSpan("invoke_agent orders", { attributes: { "gen_ai.operation.name": "invoke_agent" } }).end();
await provider.forceFlush();
await shutdown();
console.log(theirs.getFinishedSpans().map((s) => s.name).join(","));
`;
    const r = await runScript(src, { env, nodeArgs: ["--import", `${DIST_URL}register.js`] });
    expect(r.stderr).toBe("");
    expect(r.stdout.trim()).toBe("invoke_agent orders");
    await cap.waitFor((s) => s.some((x) => x.name === "invoke_agent orders"));
    await new Promise((res) => setTimeout(res, 100));
    expect(cap.spans().filter((x) => x.name === "invoke_agent orders")).toHaveLength(1);
  });

  it("without settings the app runs as before (one warning)", async () => {
    const r = await runScript(`${ESM_AGENT.replace("LABEL", "x")}\nconsole.log("ran");`, { nodeArgs: ["--import", `${DIST_URL}register.js`] });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("ran");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
  });
});
