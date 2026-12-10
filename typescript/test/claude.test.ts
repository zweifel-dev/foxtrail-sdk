import { context, propagation, trace } from "@opentelemetry/api";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { wrapQuery } from "../src/claude-query.js";
import { _resetForTests } from "../src/core.js";
import { shutdown } from "../src/index.js";
import { type Capture, startCapture } from "./helpers/capture.js";
import { commit, makeRepo } from "./helpers/fixtures.js";

const SID = "11111111-2222-3333-4444-555555555555";

/** Shaped like the SDK's Query: an async iterator with control methods over private state. */
class FakeQuery {
  #queue: Record<string, unknown>[];
  #hook?: (m: Record<string, unknown>) => void;
  #interrupted = false;
  constructor(messages: Record<string, unknown>[], hook?: (m: Record<string, unknown>) => void) {
    this.#queue = [...messages];
    this.#hook = hook;
  }
  async next(): Promise<IteratorResult<Record<string, unknown>>> {
    if (this.#interrupted || this.#queue.length === 0) return { done: true, value: undefined };
    const m = this.#queue.shift()!;
    this.#hook?.(m);
    return { done: false, value: m };
  }
  async return(value?: unknown): Promise<IteratorResult<Record<string, unknown>>> {
    this.#queue = [];
    return { done: true, value: value as undefined };
  }
  async throw(e?: unknown): Promise<IteratorResult<Record<string, unknown>>> {
    throw e;
  }
  [Symbol.asyncIterator]() {
    return this;
  }
  async interrupt(): Promise<string> {
    this.#interrupted = true;
    return "interrupted";
  }
  async setModel(model: string): Promise<string> {
    return `model ${model} with ${this.#queue.length} left`;
  }
  get left(): number {
    return this.#queue.length;
  }
}

const MESSAGES = [
  { type: "system", subtype: "init", session_id: SID, model: "claude-test" },
  { type: "assistant", session_id: SID, message: { content: [{ type: "tool_use", id: "toolu_1", name: "Bash" }] } },
  { type: "user", session_id: SID, message: { content: [{ type: "tool_result", tool_use_id: "toolu_1" }] } },
  { type: "assistant", session_id: SID, message: { content: [{ type: "text", text: "done" }] } },
  { type: "result", subtype: "success", session_id: SID, total_cost_usd: 0.01 },
];

let cap: Capture;
let repo: { dir: string; head: string };
const savedEnv = { ...process.env };

beforeAll(async () => {
  cap = await startCapture();
});
afterAll(() => cap.close());
afterEach(() => {
  trace.disable();
  context.disable();
  propagation.disable();
  _resetForTests();
  process.env = { ...savedEnv };
  cap.requests.length = 0;
});

function configure() {
  repo = makeRepo();
  process.env.FOXTRAIL_URL = cap.url;
  process.env.FOXTRAIL_TOKEN = "tok";
  delete process.env.FOXTRAIL_REPO_PATH;
  for (const k of Object.keys(process.env)) if (k.startsWith("OTEL_") || k.startsWith("CLAUDE_CODE")) delete process.env[k];
}

describe("foxtrail-agent-trail/claude query()", () => {
  it("passes every message through unchanged and keeps the control methods working", async () => {
    configure();
    let made: FakeQuery | undefined;
    const query = wrapQuery((_params: unknown) => (made = new FakeQuery(MESSAGES)));
    const q = query({ prompt: "hi", options: { cwd: repo.dir } });
    expect(q).not.toBe(made);
    expect(await q.setModel("claude-x")).toBe("model claude-x with 5 left");
    expect(q.left).toBe(5);
    const seen: unknown[] = [];
    for await (const m of q) {
      seen.push(m);
      if (seen.length === 2) expect(await q.interrupt()).toBe("interrupted");
    }
    expect(seen).toEqual(MESSAGES.slice(0, 2));
    expect(seen[0]).toBe(MESSAGES[0]);
    await shutdown();
  });

  it("merges the contract environment into options.env, keeping the caller's values", () => {
    configure();
    let got: any;
    const query = wrapQuery((params: unknown) => {
      got = params;
      return new FakeQuery([]);
    });
    const params = { prompt: "hi", options: { cwd: repo.dir, model: "m", env: { CUSTOM: "x", CLAUDE_CODE_ENABLE_TELEMETRY: "0", OTEL_RESOURCE_ATTRIBUTES: "team=billing" } } };
    query(params);
    expect(got).not.toBe(params);
    expect(params.options.env).toEqual({ CUSTOM: "x", CLAUDE_CODE_ENABLE_TELEMETRY: "0", OTEL_RESOURCE_ATTRIBUTES: "team=billing" });
    expect(got.prompt).toBe("hi");
    expect(got.options.model).toBe("m");
    expect(got.options.env).toMatchObject({
      CUSTOM: "x",
      CLAUDE_CODE_ENABLE_TELEMETRY: "0",
      OTEL_LOGS_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${cap.url}/api/otel/v1/logs`,
      OTEL_EXPORTER_OTLP_LOGS_HEADERS: "Authorization=Bearer tok",
    });
    expect(got.options.env.OTEL_RESOURCE_ATTRIBUTES).toMatch(/^team=billing,foxtrail\.autonomous=true/);
    expect(got.options.env.OTEL_RESOURCE_ATTRIBUTES).toContain("vcs.ref.head.name=main");
    expect(got.options.env.PATH).toBeUndefined();
  });

  it("sets process.env when the caller gives no options.env (the SDK copies it)", () => {
    configure();
    let got: unknown;
    const query = wrapQuery((params: unknown) => {
      got = params;
      return new FakeQuery([]);
    });
    const params = { prompt: "hi" };
    query(params);
    expect(got).toBe(params);
    expect(process.env.CLAUDE_CODE_ENABLE_TELEMETRY).toBe("1");
    expect(process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT).toBe(`${cap.url}/api/otel/v1/logs`);
  });

  it("sends refs records when the session moves the head, and at the result", async () => {
    configure();
    let made = "";
    const query = wrapQuery(
      (_p: unknown) =>
        new FakeQuery(MESSAGES, (m) => {
          // the agent commits while it works (between the tool call and its result)
          if (m.type === "user") made = commit(repo.dir, "agent fix");
        }),
    );
    for await (const _ of query({ prompt: "fix it", options: { cwd: repo.dir } })) {
      // the caller's loop
    }
    await shutdown();
    const spans = await cap.waitFor((s) => s.filter((x) => x.name === "foxtrail.refs").length >= 2);
    const refs = spans.filter((s) => s.name === "foxtrail.refs");
    expect(refs).toHaveLength(2);
    for (const r of refs) {
      expect(r.attributes).toMatchObject({
        "foxtrail.harness": "claude_code",
        "session.id": SID,
        "vcs.ref.head.revision": made,
        "vcs.ref.head.name": "main",
      });
    }
    expect(refs[0].resource["foxtrail.autonomous"]).toBe(true);
  });

  it("sends the end record when the caller stops early", async () => {
    configure();
    const query = wrapQuery((_p: unknown) => new FakeQuery(MESSAGES));
    for await (const m of query({ prompt: "x", options: { cwd: repo.dir } })) {
      if ((m as { type: string }).type === "assistant") break;
    }
    await shutdown();
    const spans = await cap.waitFor((s) => s.some((x) => x.name === "foxtrail.refs"));
    const refs = spans.filter((s) => s.name === "foxtrail.refs");
    expect(refs).toHaveLength(1);
    expect(refs[0].attributes["vcs.ref.head.revision"]).toBe(repo.head);
  });

  it("returns the SDK's own object untouched when Foxtrail is not configured", () => {
    delete process.env.FOXTRAIL_URL;
    delete process.env.FOXTRAIL_TOKEN;
    const real = new FakeQuery([]);
    const query = wrapQuery((_p: unknown) => real);
    const write = process.stderr.write;
    process.stderr.write = (() => true) as never;
    try {
      expect(query({ prompt: "x" })).toBe(real);
    } finally {
      process.stderr.write = write;
    }
  });

  it("lets the SDK's own errors through, and never throws its own", async () => {
    configure();
    const query = wrapQuery((_p: unknown) => {
      throw new Error("Claude Code executable not found");
    });
    expect(() => query({ prompt: "x" })).toThrow("Claude Code executable not found");
    const odd = wrapQuery((_p: unknown) => new FakeQuery([{ type: "system", session_id: 42 }, null as never, { type: "result" }]));
    const seen: unknown[] = [];
    for await (const m of odd(undefined as never)) seen.push(m);
    expect(seen).toHaveLength(3);
  });
});
