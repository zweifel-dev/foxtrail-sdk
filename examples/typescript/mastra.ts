// Mastra.
//
//   npm install foxtrail-agent-trail @mastra/core @mastra/observability @mastra/otel-bridge zod
//   export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
//   export ANTHROPIC_API_KEY=...
//   npx tsx mastra.ts
//
// Mastra sends OpenTelemetry only through its bridge, so add the bridge to your
// Mastra config (the `observability` block below). start() provides the rest.

import { shutdown, start } from "foxtrail-agent-trail";
import { Mastra } from "@mastra/core";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { Observability } from "@mastra/observability";
import { OtelBridge } from "@mastra/otel-bridge";
import { z } from "zod";

await start({ agent: "orders-assistant" });

const lookupOrder = createTool({
  id: "lookup_order",
  description: "Look up the status of an Acme order.",
  inputSchema: z.object({ order_id: z.string() }),
  execute: async ({ order_id }) => ({ order_id, status: "shipped" }),
});

const mastra = new Mastra({
  agents: {
    orders: new Agent({
      id: "orders-agent",
      name: "orders_agent",
      instructions: "You answer questions about Acme orders.",
      model: "anthropic/claude-sonnet-4-5",
      tools: { lookup_order: lookupOrder },
    }),
  },
  observability: new Observability({
    configs: { default: { serviceName: "orders", bridge: new OtelBridge() } },
  }),
});

const result = await mastra.getAgent("orders").generate("Where is order A-1001?");
console.log(result.text);

await shutdown();
