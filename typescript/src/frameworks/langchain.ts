/**
 * LangChain and LangGraph (JS): LangSmith's OpenTelemetry mode makes no
 * spans for graph runs, so the package uses the OpenInference LangChain
 * instrumentation when `@arizeai/openinference-instrumentation-langchain`
 * is installed: `new LangChainInstrumentation().manuallyInstrument(
 * await import("@langchain/core/callbacks/manager"))`. Skipped when the app
 * instrumented it already.
 */
import { debug } from "../log.js";
import { installed, load } from "../load.js";

export async function switchOnLangChain(): Promise<boolean> {
  const pkg = "@arizeai/openinference-instrumentation-langchain";
  if (!installed(pkg) || !installed("@langchain/core")) return false;
  const oi = await load<{ LangChainInstrumentation?: new () => { manuallyInstrument(m: unknown): void }; isPatched?: () => boolean }>(pkg);
  const manager = await load<{ CallbackManager?: unknown; openInferencePatched?: boolean }>("@langchain/core/callbacks/manager");
  if (typeof oi?.LangChainInstrumentation !== "function" || !manager?.CallbackManager) {
    debug("LangChain: the OpenInference instrumentation or @langchain/core did not load");
    return false;
  }
  if (manager.openInferencePatched || (typeof oi.isPatched === "function" && oi.isPatched())) {
    debug("LangChain: already instrumented");
    return true;
  }
  new oi.LangChainInstrumentation().manuallyInstrument(manager);
  debug("LangChain: OpenInference instrumentation switched on");
  return true;
}
