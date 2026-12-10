// OpenAI Agents SDK.
//
//   npm install foxtrail-agent-trail @arizeai/openinference-instrumentation-openai-agents \
//     @openai/agents zod
//   export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
//   export OPENAI_API_KEY=...
//   npx tsx openai-agents.ts
//
// start() adds the OpenInference bridge as an extra trace processor. Traces
// still reach the OpenAI dashboard as before.

import { shutdown, start } from "foxtrail-agent-trail";
import { Agent, run, tool } from "@openai/agents";
import { z } from "zod";

await start({ agent: "orders-assistant" });

const lookupOrder = tool({
  name: "lookup_order",
  description: "Look up the status of an Acme order.",
  parameters: z.object({ order_id: z.string() }),
  execute: async ({ order_id }) => `Order ${order_id} has shipped.`,
});

const agent = new Agent({
  name: "orders_agent",
  instructions: "You answer questions about Acme orders.",
  tools: [lookupOrder],
});
const result = await run(agent, "Where is order A-1001?");
console.log(result.finalOutput);

await shutdown();
