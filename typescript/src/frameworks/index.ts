/**
 * Framework switches. Every one is optional and guarded: a framework that
 * is not installed is skipped without loading anything, and a failure is
 * logged only with FOXTRAIL_DEBUG=1.
 *
 * - Strands Agents: always on with any global provider; nothing to do.
 * - Vercel AI SDK 7 (`ai` + `@ai-sdk/otel`): aisdk.ts.
 * - LangChain / LangGraph + OpenInference: langchain.ts.
 * - OpenAI Agents + OpenInference: openai-agents.ts.
 * - Mastra: needs `new Observability({ configs: { default: { serviceName, bridge: new OtelBridge() } } })`
 *   in the app's Mastra config (docs only).
 * - Claude Agent SDK: environment for the CLI child (claude-env.ts) and the
 *   `foxtrail-agent-trail/claude` drop-in.
 */
import { debug } from "../log.js";
import { switchOnAiSdk } from "./aisdk.js";
import { switchOnLangChain } from "./langchain.js";
import { switchOnOpenAIAgents } from "./openai-agents.js";

const SWITCHES: [string, () => Promise<boolean>][] = [
  ["ai-sdk", switchOnAiSdk],
  ["langchain", switchOnLangChain],
  ["openai-agents", switchOnOpenAIAgents],
];

/** Switch on every installed framework. Never rejects; returns the names switched on. */
export async function switchOnFrameworks(): Promise<string[]> {
  const on: string[] = [];
  await Promise.all(
    SWITCHES.map(async ([name, fn]) => {
      try {
        if (await fn()) on.push(name);
      } catch (e) {
        debug(`${name}: could not switch on`, e);
      }
    }),
  );
  return on;
}
