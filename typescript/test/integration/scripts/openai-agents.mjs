// OpenAI Agents JS: start() adds the OpenInference bridge as an extra trace processor.
import { shutdown, start } from "foxtrail-agent-trail";
import { Agent, OpenAIChatCompletionsModel, run, tool } from "@openai/agents";
import { z } from "zod";

await start({ agent: "orders-agent" });

const usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18, prompt_tokens_details: { cached_tokens: 3 } };
const fakeClient = {
  baseURL: "http://127.0.0.1:9",
  apiKey: "x",
  chat: {
    completions: {
      create: async (req) => {
        const answered = req.messages.some((m) => m.role === "tool");
        const message = answered
          ? { role: "assistant", content: "Order A-1001 has shipped." }
          : { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup_order", arguments: '{"order_id":"A-1001"}' } }] };
        return { id: `chatcmpl_${answered ? 2 : 1}`, object: "chat.completion", model: "acme-gpt-2026", created: 0, choices: [{ index: 0, message, finish_reason: answered ? "stop" : "tool_calls" }], usage };
      },
    },
  },
};
let fail = false;
const lookup = tool({
  name: "lookup_order",
  description: "Find an Acme order",
  parameters: z.object({ order_id: z.string() }),
  execute: async ({ order_id }) => {
    if (fail) throw new Error("orders service down for customer 42");
    return `Order ${order_id} shipped to Example Street`;
  },
});
const agent = new Agent({ name: "orders_agent", instructions: "You help Acme customers with orders.", model: new OpenAIChatCompletionsModel(fakeClient, "acme-gpt"), tools: [lookup] });
await run(agent, "Where is order A-1001?");
fail = true;
try { await run(agent, "Where is order A-1001?"); } catch { /* fine */ }
await new Promise((r) => setTimeout(r, 300));
await shutdown();
