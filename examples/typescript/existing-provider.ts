// A program that already sends OpenTelemetry somewhere else.
//
//   npm install foxtrail-agent-trail @strands-agents/sdk
//   export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
//   npx tsx existing-provider.ts
//
// Your provider and exporter stay exactly as they are and keep receiving
// everything. Foxtrail is a second destination, and gets only the fields in
// docs/what-is-sent.md.
//
// OpenTelemetry JS 2.x and 3.x can't add a processor to a provider after it is
// built, so pass foxtrailSpanProcessor() in with your own processors. This is
// OpenTelemetry JS 2.x; on 3.x it is the same option on `new TracerProvider()`
// from @opentelemetry/sdk-trace. On 1.x, start() alone adds Foxtrail to your
// provider.

import { foxtrailSpanProcessor, shutdown, start } from "foxtrail-agent-trail";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { Agent } from "@strands-agents/sdk";

// Your existing setup (a collector, Datadog, New Relic, Honeycomb, ...)
const provider = new NodeTracerProvider({
  resource: resourceFromAttributes({ "service.name": "orders-service" }),
  spanProcessors: [
    new BatchSpanProcessor(new OTLPTraceExporter({ url: "https://otel-collector.example.com/v1/traces" })),
    foxtrailSpanProcessor({ agent: "orders-assistant" }), // the one added line
  ],
});
provider.register();

await start(); // after your own setup; finds the processor above and adds nothing else

const agent = new Agent({ name: "orders_agent", systemPrompt: "You answer questions about Acme orders." });
console.log(String(await agent.invoke("Which Acme orders ship today?")));

await shutdown();
await provider.shutdown();
