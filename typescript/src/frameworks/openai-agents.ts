/**
 * OpenAI Agents JS: its own tracing goes to OpenAI. When
 * `@arizeai/openinference-instrumentation-openai-agents` is installed, the
 * package adds the OpenInference bridge as an extra trace processor (the
 * team's OpenAI tracing keeps working). The SDK's switches that turn
 * tracing off are never called: they would stop the bridge too.
 */
import { debug } from "../log.js";
import { installed, load } from "../load.js";

interface Instrumentation {
  manuallyInstrument(m: unknown, o?: { exclusiveProcessor?: boolean }): void;
}

export async function switchOnOpenAIAgents(): Promise<boolean> {
  const pkg = "@arizeai/openinference-instrumentation-openai-agents";
  if (!installed(pkg) || !installed("@openai/agents")) return false;
  const oi = await load<{ OpenAIAgentsInstrumentation?: new (o?: { exclusiveProcessor?: boolean }) => Instrumentation; isPatched?: () => boolean }>(pkg);
  const agents = await load<{ addTraceProcessor?: unknown; openInferencePatched?: boolean }>("@openai/agents");
  if (typeof oi?.OpenAIAgentsInstrumentation !== "function" || typeof agents?.addTraceProcessor !== "function") {
    debug("OpenAI Agents: the OpenInference instrumentation or @openai/agents did not load");
    return false;
  }
  if (agents.openInferencePatched || (typeof oi.isPatched === "function" && oi.isPatched())) {
    debug("OpenAI Agents: already instrumented");
    return true;
  }
  new oi.OpenAIAgentsInstrumentation({ exclusiveProcessor: false }).manuallyInstrument(agents, { exclusiveProcessor: false });
  debug("OpenAI Agents: OpenInference bridge added");
  return true;
}
