// Vercel AI SDK 7: start() registers the @ai-sdk/otel integration; no per-call option.
import { shutdown, start } from "foxtrail-agent-trail";
import { generateText, stepCountIs, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";

await start({ agent: "orders-agent" });

const usage = { inputTokens: { total: 11, noCache: 8, cacheRead: 3, cacheWrite: 0 }, outputTokens: { total: 7, text: 7, reasoning: 0 } };
const model = () =>
  new MockLanguageModelV4({
    provider: "acme-provider",
    modelId: "acme-model-1",
    doGenerate: [
      { content: [{ type: "tool-call", toolCallId: "call_1", toolName: "lookup_order", input: JSON.stringify({ order_id: "A-1001" }) }], finishReason: { unified: "tool-calls", raw: "tool_use" }, usage, warnings: [], response: { id: "resp_1", modelId: "acme-model-1-2026", timestamp: new Date(0) } },
      { content: [{ type: "text", text: "Order A-1001 has shipped." }], finishReason: { unified: "stop", raw: "end_turn" }, usage, warnings: [], response: { id: "resp_2", modelId: "acme-model-1-2026", timestamp: new Date(0) } },
    ],
  });
let fail = false;
const tools = {
  lookup_order: tool({
    description: "Find an Acme order",
    inputSchema: z.object({ order_id: z.string() }),
    execute: async ({ order_id }) => {
      if (fail) throw new Error("orders service down for customer 42");
      return `Order ${order_id} shipped to Example Street`;
    },
  }),
};
const run = () => generateText({ model: model(), system: "You help Acme customers with orders.", prompt: "Where is order A-1001?", tools, stopWhen: stepCountIs(3) });
await run();
fail = true;
try { await run(); } catch { /* fine */ }
await shutdown();
