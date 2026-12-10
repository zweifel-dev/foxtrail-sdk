// LangGraph: start() switches the OpenInference LangChain instrumentation on.
import { shutdown, start } from "foxtrail-agent-trail";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { z } from "zod";

await start({ agent: "orders-agent" });

class ScriptedChat extends BaseChatModel {
  constructor() { super({}); }
  _llmType() { return "scripted"; }
  bindTools() { return this; }
  _identifyingParams() { return { model_name: "acme-chat-1" }; }
  async _generate(messages) {
    const answered = messages.some((m) => m._getType?.() === "tool");
    const usage_metadata = { input_tokens: 11, output_tokens: 7, total_tokens: 18, input_token_details: { cache_read: 3 } };
    const response_metadata = { model_name: "acme-chat-1" };
    const msg = answered
      ? new AIMessage({ content: "Order A-1001 has shipped.", usage_metadata, response_metadata })
      : new AIMessage({ content: "", tool_calls: [{ id: "call_1", name: "lookup_order", args: { order_id: "A-1001" }, type: "tool_call" }], usage_metadata, response_metadata });
    return { generations: [{ text: "", message: msg }], llmOutput: { tokenUsage: { promptTokens: 11, completionTokens: 7, totalTokens: 18 } } };
  }
}
let fail = false;
const lookup = tool(
  async ({ order_id }) => {
    if (fail) throw new Error("orders service down for customer 42");
    return `Order ${order_id} shipped to Example Street`;
  },
  { name: "lookup_order", description: "Find an Acme order", schema: z.object({ order_id: z.string() }) },
);
const agent = createReactAgent({ llm: new ScriptedChat(), tools: [lookup], name: "orders_agent", prompt: "You help Acme customers with orders." });
const go = () => agent.invoke({ messages: [{ role: "user", content: "Where is order A-1001?" }] }, { configurable: { thread_id: "thread-42" } });
await go();
fail = true;
try { await go(); } catch { /* fine */ }
await shutdown();
