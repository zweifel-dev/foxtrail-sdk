/**
 * `foxtrail-agent-trail/claude`: the Claude Agent SDK with Foxtrail on.
 *
 * ```ts
 * import { query } from "foxtrail-agent-trail/claude"; // instead of "@anthropic-ai/claude-agent-sdk"
 * ```
 *
 * Everything the SDK exports is re-exported; `query` is wrapped (see
 * claude-query.ts).
 */
import { query as realQuery } from "@anthropic-ai/claude-agent-sdk";
import { wrapQuery } from "./claude-query.js";

export * from "@anthropic-ai/claude-agent-sdk";
export const query = wrapQuery(realQuery);
