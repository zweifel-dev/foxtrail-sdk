// Strands Agents: nothing to switch on; any global provider is enough.
import { shutdown, start } from "foxtrail-agent-trail";
import { Agent, Model, tool } from "@strands-agents/sdk";
import { z } from "zod";

await start({ agent: "orders-agent" });

class ScriptedModel extends Model {
  constructor() { super(); this.cfg = { modelId: "acme-model-1" }; this.turn = 0; }
  updateConfig(c) { Object.assign(this.cfg, c); }
  getConfig() { return this.cfg; }
  async *stream(messages) {
    const last = messages[messages.length - 1];
    const answered = JSON.stringify(last).includes("toolResult");
    yield { type: "modelMessageStartEvent", role: "assistant" };
    if (!answered) {
      yield { type: "modelContentBlockStartEvent", start: { type: "toolUseStart", name: "lookup_order", toolUseId: `call_${++this.turn}` } };
      yield { type: "modelContentBlockDeltaEvent", delta: { type: "toolUseInputDelta", input: JSON.stringify({ order_id: "A-1001" }) } };
      yield { type: "modelContentBlockStopEvent" };
      yield { type: "modelMessageStopEvent", stopReason: "toolUse" };
    } else {
      yield { type: "modelContentBlockDeltaEvent", delta: { type: "textDelta", text: "Order A-1001 has shipped." } };
      yield { type: "modelContentBlockStopEvent" };
      yield { type: "modelMessageStopEvent", stopReason: "endTurn" };
    }
    yield { type: "modelMetadataEvent", usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18, cacheReadInputTokens: 3 }, metrics: { latencyMs: 5 } };
  }
}

let fail = false;
const lookup = tool({
  name: "lookup_order",
  description: "Find an Acme order",
  inputSchema: z.object({ order_id: z.string() }),
  callback: async ({ order_id }) => {
    if (fail) throw new Error("orders service down for customer 42");
    return `Order ${order_id} shipped to Example Street`;
  },
});
const agent = () => new Agent({ model: new ScriptedModel(), tools: [lookup], name: "orders_agent", systemPrompt: "You help Acme customers with orders.", printer: false });
await agent().invoke("Where is order A-1001?");
fail = true;
try { await agent().invoke("Where is order A-1001?"); } catch { /* the model recovers or the run fails; both are fine */ }
await shutdown();
