// A team on OpenTelemetry JS SDK 1.x: start() adds Foxtrail to their provider.
import { shutdown, start } from "foxtrail-agent-trail";
import { trace } from "@opentelemetry/api";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";

const theirs = new InMemorySpanExporter();
const provider = new NodeTracerProvider();
provider.addSpanProcessor(new SimpleSpanProcessor(theirs));
provider.register();
await start({ agent: "orders-agent" });
const tracer = trace.getTracer("acme-agents");
tracer.startActiveSpan("invoke_agent orders_agent", (span) => {
  span.setAttribute("gen_ai.operation.name", "invoke_agent");
  span.setAttribute("gen_ai.input.messages", "Where is order A-1001?");
  tracer.startSpan("execute_tool lookup_order", { attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "lookup_order" } }).end();
  span.end();
});
await shutdown();
// the team's own exporter still got everything, content included
if (theirs.getFinishedSpans().length !== 2) throw new Error(`team exporter got ${theirs.getFinishedSpans().length}`);
if (theirs.getFinishedSpans()[1].attributes["gen_ai.input.messages"] !== "Where is order A-1001?") throw new Error("team span changed");
