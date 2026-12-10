// LangChain / LangGraph (through the OpenInference LangChain instrumentation).
//
//   npm install foxtrail-agent-trail @arizeai/openinference-instrumentation-langchain \
//     @langchain/core @langchain/langgraph @langchain/anthropic zod
//   export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
//   export ANTHROPIC_API_KEY=...
//   npx tsx langgraph.ts
//
// start() switches the instrumentation on when it is installed. Call it before
// the first agent run.

import { shutdown, start } from "foxtrail-agent-trail";
import { ChatAnthropic } from "@langchain/anthropic";
import { tool } from "@langchain/core/tools";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { z } from "zod";

await start({ agent: "orders-assistant" });

const lookupOrder = tool(async ({ order_id }) => JSON.stringify({ order_id, status: "shipped" }), {
  name: "lookup_order",
  description: "Look up the status of an Acme order.",
  schema: z.object({ order_id: z.string() }),
});

const agent = createReactAgent({
  llm: new ChatAnthropic({ model: "claude-sonnet-4-5" }),
  tools: [lookupOrder],
  name: "orders_agent",
  prompt: "You answer questions about Acme orders.",
});
const result = await agent.invoke({ messages: [{ role: "user", content: "Where is order A-1001?" }] });
console.log(result.messages.at(-1)?.content);

await shutdown();
