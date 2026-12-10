import { readFileSync } from "node:fs";

export interface SurveySpan {
  name: string;
  kind: string;
  status: { code: number; message?: string };
  attrs: Record<string, string>;
  events: string[];
  eventAttrs: string[];
}

/** Spans the survey recorded from each framework (attribute values cut to 60 characters by the survey). */
export const SURVEY: Record<string, SurveySpan[]> = JSON.parse(
  readFileSync(new URL("../fixtures/survey-spans.json", import.meta.url), "utf8"),
);

/** Keys that carry prompts, outputs, messages, tool arguments or results, or other free text. */
export const CONTENT_KEYS = [
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.system_instructions",
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  "gen_ai.tool.definitions",
  "gen_ai.tool.description",
  "gen_ai.prompt",
  "gen_ai.completion",
  "gen_ai.agent.tools",
  "system_prompt",
  "input.value",
  "output.value",
  "llm.invocation_parameters",
  "ai.prompt",
  "ai.prompt.messages",
  "ai.prompt.tools",
  "ai.response.text",
  "ai.response.toolCalls",
  "ai.toolCall.args",
  "ai.toolCall.result",
  "ai.settings.context.sessionId",
  "ai.request.headers.user-agent",
  "mastra.agent_run.input",
  "mastra.agent_run.output",
  "mastra.model_generation.input",
  "mastra.model_generation.output",
  "mastra.model_step.input",
  "mastra.model_step.output",
  "mastra.processor_run.input",
  "mastra.processor_run.output",
  "mastra.metadata.sessionId",
  "metadata",
  "error.message",
  "langsmith.metadata.session_id",
  "langsmith.metadata.thread_id",
  "session.id",
  "gen_ai.conversation.id",
];

/** Key patterns that are content wherever they appear. */
export const CONTENT_PATTERNS = [/^llm\.(input|output)_messages\./, /\.(input|output)$/, /^mastra\.metadata\./, /^ai\.settings\.context\./, /message/i];

export function isContentKey(key: string): boolean {
  return CONTENT_KEYS.includes(key) || CONTENT_PATTERNS.some((p) => p.test(key));
}

/** The survey's stringified values back to numbers where they were numbers. */
export function typed(v: string): string | number | boolean {
  if (v === "true" || v === "false") return v === "true";
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}
