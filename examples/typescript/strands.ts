// Strands Agents (also on Bedrock AgentCore).
//
//   npm install foxtrail-agent-trail @strands-agents/sdk zod
//   export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
//   npx tsx strands.ts
//
// Uses Strands' default model (Claude on Amazon Bedrock; AWS credentials needed).
// On AgentCore, where ADOT already sends to CloudWatch, Foxtrail is added next to it.

import { shutdown, start } from "foxtrail-agent-trail";
import { Agent, tool } from "@strands-agents/sdk";
import { z } from "zod";

await start({ agent: "orders-assistant" });

const lookupOrder = tool({
  name: "lookup_order",
  description: "Look up the status of an Acme order.",
  inputSchema: z.object({ order_id: z.string() }),
  callback: async ({ order_id }) => ({ order_id, status: "shipped", carrier: "Acme Freight" }),
});

const agent = new Agent({
  name: "orders_agent",
  systemPrompt: "You answer questions about Acme orders.",
  tools: [lookupOrder],
});
const result = await agent.invoke("Where is order A-1001?");
console.log(String(result));

await shutdown();
