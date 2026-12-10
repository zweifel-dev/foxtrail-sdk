/**
 * Real framework runs (installs from the AG-4 survey in /tmp/survey-ts) with
 * start() pointed at a local capture server. Skipped when an install is missing.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Capture, startCapture } from "../helpers/capture.js";
import { git, makeRepo } from "../helpers/fixtures.js";
import type { DecodedSpan } from "../helpers/otlp.js";
import { isContentKey } from "../helpers/survey.js";
import { makeProject, script, surveyInstalled } from "./project.js";

const CONTENT = ["A-1001", "Acme customers", "Example Street", "customer 42", "orders service down", "has shipped"];

let cap: Capture;
beforeAll(async () => {
  cap = await startCapture();
});
afterAll(() => cap.close());

function runIn(dir: string, file: string, env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const e: Record<string, string | undefined> = { ...process.env, ...env };
  for (const k of Object.keys(e)) if (k === "NODE_ENV" || k.startsWith("VITEST") || k.startsWith("OTEL_")) delete e[k];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { cwd: dir, env: e as NodeJS.ProcessEnv });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => child.kill("SIGKILL"), 60000);
    child.on("exit", (code) => {
      clearTimeout(t);
      resolve({ code, stdout, stderr });
    });
  });
}

interface Case {
  framework: string;
  needs: string[];
  file: string;
  ext?: string;
  /** Operation markers that must appear (key=value). */
  markers: string[];
  failedTool?: boolean;
  /** The framework records the exception's class (exception.type), so error.type is filled in. */
  errorType?: boolean;
}

const CASES: Case[] = [
  { framework: "strands", errorType: true, needs: ["@strands-agents/sdk"], file: "strands.mjs", markers: ["gen_ai.operation.name=invoke_agent", "gen_ai.operation.name=chat", "gen_ai.operation.name=execute_tool"], failedTool: true },
  { framework: "vercel", errorType: true, needs: ["ai", "@ai-sdk/otel"], file: "ai-sdk.mjs", markers: ["gen_ai.operation.name=invoke_agent", "gen_ai.operation.name=chat", "gen_ai.operation.name=execute_tool"], failedTool: true },
  { framework: "langgraph", needs: ["@langchain/langgraph", "@arizeai/openinference-instrumentation-langchain"], file: "langgraph.mjs", markers: ["openinference.span.kind=CHAIN", "openinference.span.kind=LLM", "openinference.span.kind=TOOL"], failedTool: true },
  { framework: "openai", needs: ["@openai/agents", "@arizeai/openinference-instrumentation-openai-agents"], file: "openai-agents.mjs", markers: ["openinference.span.kind=AGENT", "openinference.span.kind=LLM", "openinference.span.kind=TOOL"], failedTool: true },
  { framework: "mastra", errorType: true, needs: ["@mastra/core", "@mastra/otel-bridge"], file: "mastra.mjs", markers: ["mastra.span.type=agent_run", "gen_ai.operation.name=chat", "gen_ai.operation.name=execute_tool"], failedTool: true },
  { framework: "otel1", needs: ["@opentelemetry/sdk-trace-node"], file: "otel-sdk1.mjs", markers: ["gen_ai.operation.name=invoke_agent", "gen_ai.operation.name=execute_tool"] },
  { framework: "openai3", errorType: true, needs: ["@opentelemetry/sdk-trace", "@opentelemetry/instrumentation-openai-agents", "@openai/agents"], file: "otel-sdk3.cjs", markers: ["gen_ai.operation.name=invoke_agent", "gen_ai.operation.name=execute_tool"], failedTool: true },
];

describe("frameworks, end to end", () => {
  for (const c of CASES) {
    it.skipIf(!surveyInstalled(c.framework, c.needs))(`${c.framework}: agent spans arrive, cleaned, with head and branch`, async () => {
      cap.requests.length = 0;
      const repo = makeRepo("agent/orders-fix");
      const proj = makeProject(c.framework);
      const file = join(proj, c.file);
      writeFileSync(file, script(c.file));
      const r = await runIn(proj, file, { FOXTRAIL_URL: cap.url, FOXTRAIL_TOKEN: "tok", FOXTRAIL_REPO_PATH: repo.dir });
      expect(r.code, r.stderr).toBe(0);
      const spans = await cap.waitFor((s) => s.length > 0);
      check(spans, c, repo);
    });
  }

  it.skipIf(!surveyInstalled("claude", ["@anthropic-ai/claude-agent-sdk"]))(
    "Claude Agent SDK drop-in: environment for the CLI, messages unchanged, interrupt works, commits reported",
    async () => {
      cap.requests.length = 0;
      const repo = makeRepo("main");
      const proj = makeProject("claude");
      writeFileSync(join(proj, "fake-cli.mjs"), script("fake-claude-cli.mjs"));
      writeFileSync(join(proj, "claude.mjs"), script("claude.mjs"));
      const out = join(proj, "fake");
      const r = await runIn(proj, join(proj, "claude.mjs"), {
        FOXTRAIL_URL: cap.url,
        FOXTRAIL_TOKEN: "tok",
        FOXTRAIL_REPO_PATH: repo.dir,
        FOXTRAIL_AGENT: "test-fixer",
        FAKE_CLI: join(proj, "fake-cli.mjs"),
        FAKE_OUT: out,
      });
      expect(r.code, r.stderr).toBe(0);
      const result = JSON.parse(readFileSync(`${out}.seen.json`, "utf8"));
      expect(result.seen).toEqual([
        "system/11111111-2222-3333-4444-555555555555",
        "assistant/11111111-2222-3333-4444-555555555555",
        "user/11111111-2222-3333-4444-555555555555",
        "assistant/11111111-2222-3333-4444-555555555555",
        "result/11111111-2222-3333-4444-555555555555",
      ]);
      expect(result.interrupted).toBe("ok");
      expect(result.hasSetModel).toBe("function");
      expect(readFileSync(`${out}.in.log`, "utf8")).toContain("control_request/interrupt");
      const child = JSON.parse(readFileSync(`${out}.env.json`, "utf8")).env;
      expect(child).toMatchObject({
        CLAUDE_CODE_ENABLE_TELEMETRY: "1",
        OTEL_LOGS_EXPORTER: "otlp",
        OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: "http/protobuf",
        OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${cap.url}/api/otel/v1/logs`,
        OTEL_EXPORTER_OTLP_LOGS_HEADERS: "Authorization=Bearer tok",
        OTEL_METRICS_EXPORTER: "none",
      });
      expect(child.OTEL_RESOURCE_ATTRIBUTES).toContain("foxtrail.agent=test-fixer");
      expect(child.OTEL_RESOURCE_ATTRIBUTES).toContain("vcs.ref.head.name=main");
      const made = git(repo.dir, "rev-parse", "HEAD");
      const spans = await cap.waitFor((s) => s.filter((x) => x.name === "foxtrail.refs").length >= 2);
      const refs = spans.filter((s) => s.name === "foxtrail.refs");
      for (const s of refs) {
        expect(s.attributes).toMatchObject({ "foxtrail.harness": "claude_code", "session.id": "11111111-2222-3333-4444-555555555555", "vcs.ref.head.revision": made, "vcs.ref.head.name": "main" });
      }
    },
  );
});

function check(spans: DecodedSpan[], c: Case, repo: { dir: string; head: string }) {
  const body = cap.bodies();
  for (const text of CONTENT) expect(body, `${c.framework}: "${text}" left the machine`).not.toContain(text);
  for (const s of spans) {
    for (const key of Object.keys(s.attributes)) expect(isContentKey(key), `${c.framework} ${s.name}: ${key}`).toBe(false);
    expect(s.events).toBe(0);
    expect(s.links).toBe(0);
    expect(s.statusMessage).toBe("");
    expect(s.attributes["vcs.ref.head.revision"], s.name).toBe(repo.head);
    expect(s.attributes["vcs.ref.head.name"], s.name).toBe("agent/orders-fix");
    expect(s.resource["foxtrail.agent"]).toBe("orders-agent");
    expect(s.resource["foxtrail.autonomous"]).toBe(true);
    expect(s.resource["vcs.repository.url.full"]).toBe("https://github.com/acme/orders.git");
    expect(s.resource["telemetry.distro.name"]).toBe("foxtrail-agent-trail");
  }
  const found = new Set(spans.flatMap((s) => Object.entries(s.attributes).map(([k, v]) => `${k}=${v}`)));
  for (const m of c.markers) expect(found.has(m), `${c.framework}: missing ${m}; have ${[...found].filter((x) => /operation|kind|type/.test(x)).join(", ")}`).toBe(true);
  if (c.failedTool) {
    const failed = spans.filter((s) => s.statusCode === 2);
    expect(failed.length, `${c.framework}: a failed span`).toBeGreaterThan(0);
    if (c.errorType) expect(failed.some((s) => typeof s.attributes["error.type"] === "string"), `${c.framework}: error.type on a failed span`).toBe(true);
  }
  throughFoxtrail(c);
}

/** Foxtrail's own intake (`otlp.decode` + `ingest.batch`) reads what was sent:
 * every record accepted, autonomous runs named by the agent setting, model
 * calls with tokens, tool calls, head and branch refs. Skipped without a
 * Foxtrail checkout and virtualenv (FOXTRAIL_REPO, default /home/claude/foxtrail). */
function throughFoxtrail(c: Case) {
  const repo = process.env.FOXTRAIL_REPO ?? "/home/claude/foxtrail";
  const py = join(repo, ".venv", "bin", "python");
  if (!existsSync(py)) return;
  const dir = mkdtempSync(join(tmpdir(), "foxtrail-e2e-"));
  const files = cap.requests.filter((r) => r.path === "/api/otel/v1/traces").map((r, i) => {
    const f = join(dir, `body-${i}.bin`);
    writeFileSync(f, r.body);
    return f;
  });
  const script = join(__dirname, "..", "..", "..", "python", "tests", "integration", "foxtrail_batch.py");
  const out = spawnSync(py, [script, ...files], { cwd: repo, encoding: "utf8" });
  expect(out.status, out.stderr).toBe(0);
  const seen = JSON.parse(out.stdout);
  expect(seen.rejected, `${c.framework}: rejected by Foxtrail`).toBe(0);
  const runs = seen.runs.filter((r: any) => r.models.length || r.tools.length);
  expect(runs.length, `${c.framework}: ${out.stdout}`).toBeGreaterThan(0);
  for (const r of runs) {
    expect(r.harness).toBe("genai");
    expect(r.autonomous).toBe(true);
    expect(r.agent).toBe("orders-agent");
    expect(r.repository).toBe("acme/orders");
    expect(r.refs).toEqual(expect.arrayContaining(["branch", "head"]));
  }
  const tools = runs.flatMap((r: any) => r.tools);
  expect(tools.length, `${c.framework}: tool calls`).toBeGreaterThan(0);
  if (c.failedTool) expect(tools.some((t: any) => t[1] === false), `${c.framework}: a failed tool call`).toBe(true);
}
