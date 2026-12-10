// Claude Agent SDK: the drop-in query() from foxtrail-agent-trail/claude, against a fake Claude Code CLI.
import { query } from "foxtrail-agent-trail/claude";
import { shutdown } from "foxtrail-agent-trail";
import { writeFileSync } from "node:fs";

const seen = [];
let interrupted;
const q = query({
  prompt: "Fix the failing orders test",
  options: { pathToClaudeCodeExecutable: process.env.FAKE_CLI, executable: "node", cwd: process.env.FOXTRAIL_REPO_PATH, env: { PATH: process.env.PATH, HOME: process.env.HOME, FAKE_OUT: process.env.FAKE_OUT, FAKE_REPO: process.env.FOXTRAIL_REPO_PATH, CLAUDE_CODE_ENABLE_TELEMETRY: "1" } },
});
for await (const m of q) {
  seen.push(`${m.type}/${m.session_id ?? ""}`);
  if (m.type === "system" && interrupted === undefined) interrupted = await q.interrupt().then(() => "ok", (e) => `error: ${e.message}`);
}
await shutdown();
writeFileSync(process.env.FAKE_OUT + ".seen.json", JSON.stringify({ seen, interrupted, hasSetModel: typeof q.setModel }));
