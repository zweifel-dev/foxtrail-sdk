// Mastra: the app adds the OpenTelemetry bridge to its Mastra config (docs); start() provides the provider.
import { shutdown, start } from "foxtrail-agent-trail";
import { Mastra } from "@mastra/core";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { Observability } from "@mastra/observability";
import { OtelBridge } from "@mastra/otel-bridge";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";

await start({ agent: "orders-agent" });

const usage = { inputTokens: { total: 11, noCache: 8, cacheRead: 3, cacheWrite: 0 }, outputTokens: { total: 7, text: 7, reasoning: 0 } };
const fr = (unified, raw) => ({ unified, raw });
const streamOf = (parts) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } }) });
const model = new MockLanguageModelV4({
  provider: "acme-provider",
  modelId: "acme-model-1",
  doStream: async (opts) => {
    const answered = JSON.stringify(opts.prompt).includes('"tool-result"');
    return !answered
      ? streamOf([{ type: "stream-start", warnings: [] }, { type: "tool-call", toolCallId: "call_1", toolName: "lookup_order", input: '{"order_id":"A-1001"}' }, { type: "finish", finishReason: fr("tool-calls", "tool_use"), usage }])
      : streamOf([{ type: "stream-start", warnings: [] }, { type: "text-start", id: "t1" }, { type: "text-delta", id: "t1", delta: "Order A-1001 has shipped." }, { type: "text-end", id: "t1" }, { type: "finish", finishReason: fr("stop", "end_turn"), usage }]);
  },
  doGenerate: async (opts) => {
    const answered = JSON.stringify(opts.prompt).includes('"tool-result"');
    return !answered
      ? { content: [{ type: "tool-call", toolCallId: "call_1", toolName: "lookup_order", input: '{"order_id":"A-1001"}' }], finishReason: fr("tool-calls", "tool_use"), usage, warnings: [] }
      : { content: [{ type: "text", text: "Order A-1001 has shipped." }], finishReason: fr("stop", "end_turn"), usage, warnings: [] };
  },
});
let fail = false;
const lookup = createTool({
  id: "lookup_order",
  description: "Find an Acme order",
  inputSchema: z.object({ order_id: z.string() }),
  execute: async ({ order_id }) => {
    if (fail) throw new Error("orders service down for customer 42");
    return `Order ${order_id} shipped to Example Street`;
  },
});
const agent = new Agent({ id: "orders-agent", name: "orders_agent", instructions: "You help Acme customers with orders.", model, tools: { lookup_order: lookup } });
const mastra = new Mastra({
  agents: { orders: agent },
  observability: new Observability({ configs: { default: { serviceName: "orders", bridge: new OtelBridge() } } }),
  logger: false,
});
const a = mastra.getAgent("orders");
await a.generate("Where is order A-1001?");
fail = true;
try { await a.generate("Where is order A-1001?"); } catch { /* fine */ }
await new Promise((r) => setTimeout(r, 500));
await shutdown();
