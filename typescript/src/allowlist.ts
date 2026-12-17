/**
 * What leaves the machine: the structural attributes Foxtrail reads.
 *
 * Everything not named here is dropped before export: prompts, model
 * outputs, messages, system instructions, tool arguments and results, tool
 * schemas, error messages and stack traces, span events, links, status
 * descriptions, user ids and anything a framework adds later.
 *
 * The Python package (`foxtrail_sdk/allowlist.py`) and
 * docs/what-is-sent.md list the same keys; tests keep them in step.
 */
import type { AttributeValue, Attributes } from "@opentelemetry/api";

export const MAX_TEXT = 200;
export const MAX_ITEMS = 32;

export const SPAN_ATTRIBUTES: ReadonlySet<string> = new Set([
  // OpenTelemetry GenAI conventions (Strands, AI SDK 7, Mastra, OpenTelemetry contrib)
  "gen_ai.operation.name",
  "gen_ai.agent.name",
  "gen_ai.agent.id",
  "gen_ai.workflow.name",
  "gen_ai.request.model",
  "gen_ai.response.model",
  "gen_ai.provider.name",
  "gen_ai.system",
  "gen_ai.usage.input_tokens",
  "gen_ai.usage.output_tokens",
  "gen_ai.usage.total_tokens",
  "gen_ai.usage.prompt_tokens",
  "gen_ai.usage.completion_tokens",
  "gen_ai.usage.cache_read.input_tokens",
  "gen_ai.usage.cache_creation.input_tokens",
  "gen_ai.usage.reasoning.output_tokens",
  "gen_ai.tool.name",
  "gen_ai.tool.call.id",
  "gen_ai.tool.type",
  "gen_ai.tool.status",
  "error.type",
  "operation.cost",
  // OpenInference (LangChain / LangGraph and OpenAI Agents bridges)
  "openinference.span.kind",
  "llm.model_name",
  "llm.system",
  "llm.provider",
  "llm.token_count.prompt",
  "llm.token_count.completion",
  "llm.token_count.total",
  "llm.token_count.prompt_details.cache_read",
  "llm.token_count.prompt_details.cache_write",
  "llm.token_count.completion_details.reasoning",
  "tool.name",
  "agent.name",
  "graph.node.id",
  // LangSmith
  "langsmith.span.kind",
  "langsmith.metadata.lc_agent_name",
  "langsmith.metadata.ls_model_name",
  "langsmith.metadata.ls_provider",
  // Vercel AI SDK (legacy `ai.*` spans)
  "ai.operationId",
  "ai.telemetry.functionId",
  "ai.model.id",
  "ai.model.provider",
  "ai.response.model",
  "ai.usage.inputTokens",
  "ai.usage.outputTokens",
  "ai.usage.promptTokens",
  "ai.usage.completionTokens",
  "ai.usage.cachedInputTokens",
  "ai.toolCall.name",
  "ai.toolCall.id",
  // Mastra
  "mastra.span.type",
]);

/** Any key starting with one of these is kept too. */
export const SPAN_PREFIXES: readonly string[] = ["vcs.", "foxtrail."];

/**
 * Resource attributes kept on the copy Foxtrail receives. Host, process,
 * container, cloud and user attributes of the team's own resource are not
 * sent.
 */
export const RESOURCE_ATTRIBUTES: ReadonlySet<string> = new Set([
  "service.name",
  "service.namespace",
  "service.version",
  "deployment.environment",
  "deployment.environment.name",
  "telemetry.sdk.name",
  "telemetry.sdk.language",
  "telemetry.sdk.version",
  "telemetry.distro.name",
  "telemetry.distro.version",
]);

/**
 * A span is sent only when it carries one of these (or a `foxtrail.*` key):
 * it belongs to an agent framework. A web request or database span of the
 * same process is not sent at all.
 */
export const MARKERS: ReadonlySet<string> = new Set([
  "gen_ai.operation.name",
  "gen_ai.agent.name",
  "gen_ai.tool.name",
  "openinference.span.kind",
  "langsmith.span.kind",
  "ai.operationId",
  "mastra.span.type",
]);

/** Usage JSON LangSmith puts on model spans; read for cache tokens, never sent. */
export const LANGSMITH_USAGE = "langsmith.metadata.usage_metadata";

export function spanKeyAllowed(key: string): boolean {
  return SPAN_ATTRIBUTES.has(key) || SPAN_PREFIXES.some((p) => key.startsWith(p));
}

export function resourceKeyAllowed(key: string): boolean {
  return RESOURCE_ATTRIBUTES.has(key) || SPAN_PREFIXES.some((p) => key.startsWith(p));
}

export function isAgentSpan(attributes: Attributes | undefined | null): boolean {
  if (!attributes) return false;
  for (const key of Object.keys(attributes)) {
    if (MARKERS.has(key) || key.startsWith("foxtrail.")) return true;
  }
  return false;
}

export function clip(value: string, limit = MAX_TEXT): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

type Scalar = string | number | boolean;

function cleanScalar(value: unknown): Scalar | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") return clip(value);
  return undefined;
}

/** `value` cut to size, or undefined when it is not a plain scalar or a list of one kind of them. */
export function cleanValue(value: unknown): AttributeValue | undefined {
  if (Array.isArray(value)) {
    const items: Scalar[] = [];
    for (const item of value.slice(0, MAX_ITEMS)) {
      const v = cleanScalar(item);
      if (v === undefined) return undefined;
      items.push(v);
    }
    if (new Set(items.map((i) => typeof i)).size > 1) return undefined;
    return items as AttributeValue;
  }
  return cleanScalar(value);
}

export function filterAttributes(attributes: Attributes | undefined | null, resource = false): Attributes {
  const allowed = resource ? resourceKeyAllowed : spanKeyAllowed;
  const out: Attributes = {};
  if (!attributes) return out;
  for (const [key, value] of Object.entries(attributes)) {
    if (!allowed(key)) continue;
    if (key === "gen_ai.usage.total_tokens" || key === "llm.token_count.total") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) continue;
    }
    const v = cleanValue(value);
    if (v !== undefined) out[key] = v;
  }
  return out;
}
