// A team on OpenTelemetry JS SDK 3.x (api 1.10) with the OpenTelemetry contrib OpenAI Agents
// instrumentation: the provider cannot be joined from outside, so the team adds the one line.
const { trace, context } = require("@opentelemetry/api");
const { TracerProvider, InMemorySpanExporter, SimpleSpanProcessor } = require("@opentelemetry/sdk-trace");
const { AsyncLocalStorageContextManager } = require("@opentelemetry/context-async-hooks");
const { foxtrailSpanProcessor, shutdown, start } = require("foxtrail-agent-trail");

const theirs = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: theirs }), foxtrailSpanProcessor({ agent: "orders-agent" })] });
context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
trace.setGlobalTracerProvider(provider);
const { OpenAIAgentsInstrumentation } = require("@opentelemetry/instrumentation-openai-agents");
const inst = new OpenAIAgentsInstrumentation({ captureMessageContent: true, disableOpenAITraceExport: true });
inst.setTracerProvider?.(provider);
inst.enable();
const { Agent, run, tool, OpenAIChatCompletionsModel } = require("@openai/agents");
const { z } = require("zod");

const usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };
const fakeClient = { baseURL: "http://127.0.0.1:9", apiKey: "x", chat: { completions: { create: async (req) => {
  const answered = req.messages.some((m) => m.role === "tool");
  const message = answered ? { role: "assistant", content: "Order A-1001 has shipped." } : { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup_order", arguments: '{"order_id":"A-1001"}' } }] };
  return { id: "c", object: "chat.completion", model: "acme-gpt", created: 0, choices: [{ index: 0, message, finish_reason: answered ? "stop" : "tool_calls" }], usage };
} } } };
let fail = false;
const lookup = tool({ name: "lookup_order", description: "Find an Acme order", parameters: z.object({ order_id: z.string() }), execute: async ({ order_id }) => { if (fail) throw new Error("orders service down for customer 42"); return `Order ${order_id} shipped to Example Street`; } });
const agent = new Agent({ name: "orders_agent", instructions: "You help Acme customers with orders.", model: new OpenAIChatCompletionsModel(fakeClient, "acme-gpt"), tools: [lookup] });
(async () => {
  await start();
  await run(agent, "Where is order A-1001?");
  fail = true;
  try { await run(agent, "Where is order A-1001?"); } catch {}
  await new Promise((r) => setTimeout(r, 300));
  await shutdown();
  if (theirs.getFinishedSpans().length === 0) throw new Error("team exporter got nothing");
})();
