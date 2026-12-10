// Vercel AI SDK 7.
//
//   npm install foxtrail-agent-trail ai @ai-sdk/otel @ai-sdk/anthropic zod
//   export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
//   export ANTHROPIC_API_KEY=...
//   npx tsx ai-sdk.ts
//
// With @ai-sdk/otel installed, start() registers its OpenTelemetry integration,
// so every generateText and streamText call is traced with no option per call.
// (AI SDK 4 to 6: add `experimental_telemetry: { isEnabled: true }` to each call.)

import { shutdown, start } from "foxtrail-agent-trail";
import { anthropic } from "@ai-sdk/anthropic";
import { generateText, stepCountIs, tool } from "ai";
import { z } from "zod";

await start({ agent: "orders-assistant" });

const { text } = await generateText({
  model: anthropic("claude-sonnet-4-5"),
  system: "You answer questions about Acme orders.",
  prompt: "Where is order A-1001?",
  tools: {
    lookup_order: tool({
      description: "Look up the status of an Acme order.",
      inputSchema: z.object({ order_id: z.string() }),
      execute: async ({ order_id }) => ({ order_id, status: "shipped" }),
    }),
  },
  stopWhen: stepCountIs(3),
});
console.log(text);

await shutdown();
