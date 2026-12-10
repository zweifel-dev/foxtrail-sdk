// A stand-in for the Claude Code CLI (stream-json over stdio). It records its environment and
// makes one commit in FAKE_REPO while "working", like an agent would.
import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import readline from "node:readline";

const outFile = process.env.FAKE_OUT;
writeFileSync(outFile + ".env.json", JSON.stringify({ env: process.env, args: process.argv.slice(2) }));
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const SID = "11111111-2222-3333-4444-555555555555";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  appendFileSync(outFile + ".in.log", `${m.type}/${m.request?.subtype ?? ""}\n`);
  if (m.type === "control_request") {
    const resp = m.request?.subtype === "initialize" ? { commands: [], models: [], account: {}, output_style: "default", available_output_styles: [] } : {};
    out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: resp } });
  } else if (m.type === "user") {
    out({ type: "system", subtype: "init", session_id: SID, uuid: "u0", cwd: process.cwd(), tools: ["Bash"], mcp_servers: [], model: "claude-test", permissionMode: "default", slash_commands: [], output_style: "default", skills: [], plugins: [], apiKeySource: "none", claude_code_version: "fake" });
    out({ type: "assistant", session_id: SID, uuid: "u1", parent_tool_use_id: null, message: { id: "msg_1", type: "message", role: "assistant", model: "claude-test", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "git commit" } }], stop_reason: "tool_use", usage: { input_tokens: 11, output_tokens: 7 } } });
    const g = (...a) => execFileSync("git", a, { cwd: process.env.FAKE_REPO, env: { ...process.env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.com" } });
    writeFileSync(`${process.env.FAKE_REPO}/fix.txt`, "fixed");
    g("add", ".");
    g("commit", "-q", "-m", "fix orders test");
    setTimeout(() => {
      out({ type: "user", session_id: SID, uuid: "u2", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok", is_error: false }] } });
      out({ type: "assistant", session_id: SID, uuid: "u3", parent_tool_use_id: null, message: { id: "msg_2", type: "message", role: "assistant", model: "claude-test", content: [{ type: "text", text: "done" }], stop_reason: "end_turn", usage: { input_tokens: 20, output_tokens: 2 } } });
      out({ type: "result", subtype: "success", session_id: SID, uuid: "u4", is_error: false, num_turns: 2, result: "done", duration_ms: 5, duration_api_ms: 4, stop_reason: "end_turn", total_cost_usd: 0.001, usage: { input_tokens: 31, output_tokens: 9 }, modelUsage: {}, permission_denials: [] });
      setTimeout(() => process.exit(0), 50);
    }, 50);
  }
});
