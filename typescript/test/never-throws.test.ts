import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Capture, startCapture } from "./helpers/capture.js";
import { runScript } from "./helpers/child.js";
import { tempDir } from "./helpers/fixtures.js";

let cap: Capture;
let closedPort: number;

beforeAll(async () => {
  cap = await startCapture();
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  closedPort = (srv.address() as { port: number }).port;
  await new Promise<void>((r) => srv.close(() => r()));
});
afterAll(() => cap.close());

const AGENT_SPAN = `
import { trace } from "@opentelemetry/api";
const tracer = trace.getTracer("demo");
tracer.startSpan("invoke_agent orders", { attributes: { "gen_ai.operation.name": "invoke_agent" } }).end();
`;

// Child scripts resolve @opentelemetry/api from the package folder (dist/../node_modules).
const preamble = `import { createRequire } from "node:module"; const require = createRequire("DISTDIR"); const api = require("@opentelemetry/api");\n`;
const withApi = (s: string) => preamble + s.replace('import { trace } from "@opentelemetry/api";', "const { trace } = api;");

describe("never breaks the agent", () => {
  it("without settings: one warning, no throw, normal exit", async () => {
    const r = await runScript(withApi(`const m = await import("PKG/index.js"); await m.start(); await m.start(); m.foxtrailSpanProcessor(); ${AGENT_SPAN} console.log("agent done");`));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("agent done");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("FOXTRAIL_URL and FOXTRAIL_TOKEN not set");
  });

  it("FOXTRAIL_DISABLED: silent", async () => {
    const r = await runScript(withApi(`const m = await import("PKG/index.js"); await m.start(); ${AGENT_SPAN}`), {
      env: { FOXTRAIL_URL: cap.url, FOXTRAIL_TOKEN: "t", FOXTRAIL_DISABLED: "1" },
    });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
  });

  it("Foxtrail unreachable: silent, exits promptly with the app's code", async () => {
    const r = await runScript(withApi(`const m = await import("PKG/index.js"); await m.start(); ${AGENT_SPAN} process.exitCode = 3;`), {
      env: { FOXTRAIL_URL: `http://127.0.0.1:${closedPort}`, FOXTRAIL_TOKEN: "t" },
    });
    expect(r.code).toBe(3);
    expect(r.stderr).toBe("");
    expect(r.ms).toBeLessThan(8000);
  });

  it("a bad address never throws", async () => {
    const r = await runScript(withApi(`const m = await import("PKG/index.js"); await m.start({ url: "not a url", token: "t" }); ${AGENT_SPAN} await m.shutdown(); console.log("ok");`));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("ok");
    expect(r.stderr).toBe("");
  });

  it("with FOXTRAIL_DEBUG, export failures are printed", async () => {
    const r = await runScript(withApi(`const m = await import("PKG/index.js"); await m.start(); ${AGENT_SPAN} await m.shutdown();`), {
      env: { FOXTRAIL_URL: `http://127.0.0.1:${closedPort}`, FOXTRAIL_TOKEN: "t", FOXTRAIL_DEBUG: "1" },
    });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("export to");
    expect(r.stderr).toContain("ECONNREFUSED");
  });

  it("flushes at a natural exit (no shutdown call)", async () => {
    cap.requests.length = 0;
    const r = await runScript(withApi(`const m = await import("PKG/index.js"); m.start(); ${AGENT_SPAN}`), {
      env: { FOXTRAIL_URL: cap.url, FOXTRAIL_TOKEN: "t" },
    });
    expect(r.code).toBe(0);
    expect(cap.spans().map((s) => s.name)).toContain("invoke_agent orders");
  });

  it.skipIf(process.platform === "win32")("SIGTERM with no handler of the app's: flushes, then ends by SIGTERM as before", async () => {
    cap.requests.length = 0;
    const r = await runScript(
      withApi(`const m = await import("PKG/index.js"); await m.start(); ${AGENT_SPAN} setInterval(() => {}, 1000); setTimeout(() => process.kill(process.pid, "SIGTERM"), 50);`),
      { env: { FOXTRAIL_URL: cap.url, FOXTRAIL_TOKEN: "t" } },
    );
    expect(r.signal).toBe("SIGTERM");
    expect(cap.spans().map((s) => s.name)).toContain("invoke_agent orders");
  });

  it.skipIf(process.platform === "win32")("SIGTERM with the app's own handler: the app decides", async () => {
    const r = await runScript(
      withApi(
        `const m = await import("PKG/index.js"); await m.start(); process.on("SIGTERM", () => { console.log("app cleanup"); process.exit(7); }); ${AGENT_SPAN} setInterval(() => {}, 1000); setTimeout(() => process.kill(process.pid, "SIGTERM"), 50);`,
      ),
      { env: { FOXTRAIL_URL: cap.url, FOXTRAIL_TOKEN: "t" } },
    );
    expect(r.code).toBe(7);
    expect(r.stdout).toContain("app cleanup");
  });

  it("an installed framework that fails to load is skipped", async () => {
    const dir = tempDir();
    for (const [name, code] of [
      ["ai", "throw new Error('broken ai install');"],
      ["@ai-sdk/otel", "export class OpenTelemetry {}"],
      ["@arizeai/openinference-instrumentation-langchain", "export class LangChainInstrumentation { manuallyInstrument() { throw new Error('x'); } }"],
      ["@langchain/core", "export const x = 1;"],
    ] as const) {
      const p = join(dir, "node_modules", name);
      mkdirSync(p, { recursive: true });
      writeFileSync(join(p, "package.json"), JSON.stringify({ name, type: "module", main: "index.js", exports: { ".": "./index.js", "./callbacks/manager": "./manager.js" } }));
      writeFileSync(join(p, "index.js"), code);
      writeFileSync(join(p, "manager.js"), "export class CallbackManager {}");
    }
    const r = await runScript(withApi(`const m = await import("PKG/index.js"); await m.start(); ${AGENT_SPAN} await m.shutdown(); console.log("ok");`), {
      cwd: dir,
      env: { FOXTRAIL_URL: cap.url, FOXTRAIL_TOKEN: "t" },
    });
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("ok");
  });
});
