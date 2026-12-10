import { describe, expect, it } from "vitest";
import { encodeSpans } from "../src/exporter.js";
import { Watcher, refsRecord } from "../src/refs.js";
import { Reader, reader } from "../src/vcs.js";
import { decodeTraces } from "./helpers/otlp.js";
import { commit, git, makeRepo } from "./helpers/fixtures.js";
import type { ReadableSpan } from "@opentelemetry/sdk-trace-base";

const RESOURCE = { attributes: { "service.name": "claude-code", "foxtrail.autonomous": true } };

describe("foxtrail.refs records", () => {
  it("have the contract's shape", () => {
    const head = "f".repeat(40);
    const span = refsRecord("11111111-2222-3333-4444-555555555555", { head, branch: "main", repositoryUrl: "https://github.com/acme/orders" }, RESOURCE);
    const [d] = decodeTraces(encodeSpans([span]));
    expect(d.name).toBe("foxtrail.refs");
    expect(d.kind).toBe(1); // INTERNAL
    expect(d.start).toBe(d.end);
    expect(d.start).toBeGreaterThan(0n);
    expect(d.parentSpanId).toBe("");
    expect(d.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(d.attributes).toEqual({
      "foxtrail.harness": "claude_code",
      "session.id": "11111111-2222-3333-4444-555555555555",
      "vcs.ref.head.revision": head,
      "vcs.ref.head.name": "main",
      "vcs.repository.url.full": "https://github.com/acme/orders",
    });
    expect(d.resource["service.name"]).toBe("claude-code");
    const other = refsRecord("s", { head }, RESOURCE);
    expect(other.spanContext().traceId).not.toBe(span.spanContext().traceId);
  });

  it("are sent when the head or branch moves, and once at the end", () => {
    const { dir, head } = makeRepo();
    const sent: ReadableSpan[] = [];
    const w = new Watcher((s) => sent.push(s), () => RESOURCE, (p) => (p ? reader(p) : new Reader(dir, {})));
    w.begin("sess-1");
    expect(w.moved("sess-1")).toBe(false);
    expect(sent).toHaveLength(0);
    const second = commit(dir, "agent change");
    expect(w.moved("sess-1")).toBe(true);
    expect(w.moved("sess-1")).toBe(false);
    git(dir, "checkout", "-q", "-b", "agent/fix");
    expect(w.moved("sess-1")).toBe(true);
    w.ended("sess-1");
    expect(sent.map((s) => [s.attributes["vcs.ref.head.revision"], s.attributes["vcs.ref.head.name"]])).toEqual([
      [second, "main"],
      [second, "agent/fix"],
      [second, "agent/fix"],
    ]);
    expect(sent.every((s) => s.attributes["session.id"] === "sess-1")).toBe(true);
    expect(head).not.toBe(second);
  });

  it("ignore empty session ids", () => {
    const sent: ReadableSpan[] = [];
    const w = new Watcher((s) => sent.push(s), () => RESOURCE, () => new Reader("/", {}));
    w.begin("");
    expect(w.moved("")).toBe(false);
    w.ended("");
    expect(sent).toHaveLength(0);
  });
});
