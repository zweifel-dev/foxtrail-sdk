// Claude Agent SDK.
//
//   npm install foxtrail-agent-trail @anthropic-ai/claude-agent-sdk
//   export FOXTRAIL_URL=https://foxtrail.example.com FOXTRAIL_TOKEN=foxtrail_otel_...
//   export ANTHROPIC_API_KEY=...
//   cd /path/to/your/repository
//   npx tsx claude-agent-sdk.ts
//
// Import query() from foxtrail-agent-trail/claude instead of the SDK. It is the
// SDK's own query(): it also switches on Claude Code's telemetry for the session
// and reports the commits the session makes. Everything else in the SDK is
// re-exported unchanged.

import { query } from "foxtrail-agent-trail/claude";
import { shutdown } from "foxtrail-agent-trail";

const messages = query({
  prompt: "Add a CHANGELOG.md entry for the new orders export, then commit it.",
  options: {
    allowedTools: ["Read", "Edit", "Bash(git add:*)", "Bash(git commit:*)"],
    permissionMode: "acceptEdits",
  },
});
for await (const message of messages) {
  if (message.type === "result" && message.subtype === "success") console.log(message.result);
}

await shutdown();
