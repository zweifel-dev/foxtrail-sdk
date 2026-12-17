import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MARKERS,
  RESOURCE_ATTRIBUTES,
  SPAN_ATTRIBUTES,
  cleanValue,
  filterAttributes,
  isAgentSpan,
  spanKeyAllowed,
} from "../src/allowlist.js";
import { CONTENT_KEYS, SURVEY, isContentKey, typed } from "./helpers/survey.js";

const PLAN_KEYS = `gen_ai.operation.name, gen_ai.agent.name, gen_ai.agent.id, gen_ai.workflow.name, gen_ai.request.model, gen_ai.response.model, gen_ai.provider.name, gen_ai.system, gen_ai.usage.input_tokens, gen_ai.usage.output_tokens, gen_ai.usage.total_tokens, gen_ai.usage.prompt_tokens, gen_ai.usage.completion_tokens, gen_ai.usage.cache_read.input_tokens, gen_ai.usage.cache_creation.input_tokens, gen_ai.usage.reasoning.output_tokens, gen_ai.tool.name, gen_ai.tool.call.id, gen_ai.tool.type, gen_ai.tool.status, error.type, operation.cost, openinference.span.kind, llm.model_name, llm.system, llm.provider, llm.token_count.prompt, llm.token_count.completion, llm.token_count.total, llm.token_count.prompt_details.cache_read, llm.token_count.prompt_details.cache_write, llm.token_count.completion_details.reasoning, tool.name, agent.name, graph.node.id, langsmith.span.kind, langsmith.metadata.lc_agent_name, langsmith.metadata.ls_model_name, langsmith.metadata.ls_provider, ai.operationId, ai.telemetry.functionId, ai.model.id, ai.model.provider, ai.response.model, ai.usage.inputTokens, ai.usage.outputTokens, ai.usage.promptTokens, ai.usage.completionTokens, ai.usage.cachedInputTokens, ai.toolCall.name, ai.toolCall.id, mastra.span.type`
  .split(",")
  .map((k) => k.trim());

describe("allowlist", () => {
  it("is exactly the plan's contract", () => {
    expect([...SPAN_ATTRIBUTES].sort()).toEqual([...PLAN_KEYS].sort());
    expect(spanKeyAllowed("vcs.ref.head.revision")).toBe(true);
    expect(spanKeyAllowed("foxtrail.anything")).toBe(true);
    expect(spanKeyAllowed("vcsx")).toBe(false);
  });

  it("the survey recorded the content keys this test looks for", () => {
    const seen = new Set(Object.values(SURVEY).flatMap((spans) => spans.flatMap((s) => Object.keys(s.attrs))));
    const missing = CONTENT_KEYS.filter((k) => !seen.has(k));
    // every content key listed comes from a real framework run (a few only appear on some spans)
    expect(missing.filter((k) => !["ai.prompt", "langsmith.metadata.thread_id"].includes(k))).toEqual([]);
  });

  for (const [framework, spans] of Object.entries(SURVEY)) {
    it(`${framework}: no content key passes, structural keys do`, () => {
      expect(spans.length).toBeGreaterThan(0);
      let kept = 0;
      for (const span of spans) {
        const attrs = Object.fromEntries(Object.entries(span.attrs).map(([k, v]) => [k, typed(v)]));
        const out = filterAttributes(attrs);
        for (const key of Object.keys(out)) {
          expect(isContentKey(key), `${framework} ${span.name}: ${key} is content`).toBe(false);
          expect(spanKeyAllowed(key)).toBe(true);
        }
        for (const key of Object.keys(attrs)) {
          if (isContentKey(key)) expect(out[key], `${framework} ${span.name}: ${key}`).toBeUndefined();
          if (SPAN_ATTRIBUTES.has(key)) expect(out[key]).toBeDefined();
        }
        kept += Object.keys(out).length;
      }
      expect(kept).toBeGreaterThan(0);
    });

    it(`${framework}: agent spans carry an operation marker`, () => {
      const agentSpans = spans.filter((s) => isAgentSpan(s.attrs));
      expect(agentSpans.length).toBeGreaterThan(0);
      const markers = new Set(agentSpans.flatMap((s) => Object.keys(s.attrs).filter((k) => MARKERS.has(k))));
      expect(markers.size).toBeGreaterThan(0);
    });
  }

  it.each(["gen_ai.usage.total_tokens", "llm.token_count.total"])("keeps only nonnegative safe integers for %s", (key) => {
    for (const value of [0, 18]) expect(filterAttributes({ [key]: value })).toEqual({ [key]: value });
    for (const value of ["private-content", "18", true, [18], 1.5, -1, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Infinity]) {
      expect(filterAttributes({ [key]: value })).toEqual({});
    }
  });

  it("cuts text and keeps only plain values", () => {
    expect(cleanValue("x".repeat(500))).toHaveLength(200);
    expect(cleanValue(3)).toBe(3);
    expect(cleanValue(true)).toBe(true);
    expect(cleanValue(Number.NaN)).toBeUndefined();
    expect(cleanValue({ a: 1 })).toBeUndefined();
    expect(cleanValue(["a", "b"])).toEqual(["a", "b"]);
    expect(cleanValue(["a", 1])).toBeUndefined();
    expect(cleanValue([{}])).toBeUndefined();
    expect((cleanValue(Array.from({ length: 100 }, (_, i) => i)) as number[]).length).toBe(32);
    expect(filterAttributes(undefined)).toEqual({});
  });

  it("keeps only harmless resource keys of a team's resource", () => {
    const out = filterAttributes(
      { "service.name": "orders", "host.name": "build-7.internal", "process.command_args": ["--key", "x"], "user.email": "dev@example.com", "vcs.ref.head.name": "main" },
      true,
    );
    expect(out).toEqual({ "service.name": "orders", "vcs.ref.head.name": "main" });
    expect(RESOURCE_ATTRIBUTES.has("host.name")).toBe(false);
  });

  const python = new URL("../../python/src/foxtrail_sdk/allowlist.py", import.meta.url);
  it.skipIf(!existsSync(python))("matches the Python package's allowlist", () => {
    const text = readFileSync(python, "utf8").replace(/\r\n/g, "\n");
    const block = (name: string) => {
      const start = text.indexOf(`${name} = frozenset(`);
      const end = text.indexOf("\n)\n", start);
      return new Set([...text.slice(start, end).replace(/#.*$/gm, "").matchAll(/"([^"]+)"/g)].map((m) => m[1]));
    };
    expect([...block("SPAN_ATTRIBUTES")].sort()).toEqual([...SPAN_ATTRIBUTES].sort());
    expect([...block("RESOURCE_ATTRIBUTES")].sort()).toEqual([...RESOURCE_ATTRIBUTES].sort());
    expect([...block("MARKERS")].sort()).toEqual([...MARKERS].sort());
  });

  const docs = new URL("../../docs/what-is-sent.md", import.meta.url);
  it.skipIf(!existsSync(docs))("every allowed key is listed in docs/what-is-sent.md", () => {
    const text = readFileSync(docs, "utf8").replace(/\r\n/g, "\n");
    for (const key of SPAN_ATTRIBUTES) expect(text, key).toContain(key);
  });
});
