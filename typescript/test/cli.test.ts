import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { delimiter, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { check, commandKind, envText, main, registerFlag, run, withNodeOptions, withSessionId } from "../src/cli.js";
import { _resetForTests } from "../src/core.js";
import { resolveSettings } from "../src/settings.js";
import { type Capture, startCapture } from "./helpers/capture.js";
import { DIST } from "./helpers/child.js";
import { git, makeRepo, tempDir } from "./helpers/fixtures.js";

let cap: Capture;
let closedPort: number;
const saved = { ...process.env };

beforeAll(async () => {
  cap = await startCapture();
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  closedPort = (srv.address() as { port: number }).port;
  await new Promise<void>((r) => srv.close(() => r()));
});
afterAll(() => cap.close());
afterEach(() => {
  process.env = { ...saved };
  cap.status = 200;
  cap.requests.length = 0;
  _resetForTests();
});

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out: (s: string) => out.push(s), err: (s: string) => err.push(s), lines: { out, err } };
}

function bin(args: string[], env: Record<string, string | undefined> = {}, opts: { killAfterMs?: number; signal?: NodeJS.Signals } = {}) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve) => {
    const e = { ...process.env, ...env };
    for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
    const child = spawn(process.execPath, [join(DIST, "bin.js"), ...args], { env: e as NodeJS.ProcessEnv });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    if (opts.killAfterMs) setTimeout(() => child.kill(opts.signal ?? "SIGTERM"), opts.killAfterMs);
    child.on("exit", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

describe("foxtrail-sdk check", () => {
  const settings = () => resolveSettings({ url: cap.url, token: "tok" }, {});

  it("200: all good, and the test record arrives", async () => {
    const r = await check(settings());
    expect(r).toMatchObject({ ok: true, status: 200 });
    expect(r.message).toContain("received the test record");
    const [span] = cap.spans();
    expect(span.name).toBe("foxtrail.check");
    expect(cap.requests[0].headers.authorization).toBe("Bearer tok");
  });

  it("401: wrong token", async () => {
    cap.status = 401;
    const r = await check(settings());
    expect(r).toMatchObject({ ok: false, status: 401 });
    expect(r.message).toContain("token is wrong");
  });

  it("404: agent telemetry switched off", async () => {
    cap.status = 404;
    const r = await check(settings());
    expect(r).toMatchObject({ ok: false, status: 404 });
    expect(r.message).toContain("switched off");
  });

  it("unreachable", async () => {
    const r = await check(resolveSettings({ url: `http://127.0.0.1:${closedPort}`, token: "tok" }, {}));
    expect(r.ok).toBe(false);
    expect(r.status).toBeUndefined();
    expect(r.message).toContain("Could not reach Foxtrail");
  });

  it("missing settings", async () => {
    expect((await check(resolveSettings({}, {}))).message).toContain("FOXTRAIL_URL is not set");
    expect((await check(resolveSettings({ url: cap.url }, {}))).message).toContain("FOXTRAIL_TOKEN is not set");
  });

  it("the command exits 0 on success and 1 otherwise", async () => {
    const ok = await bin(["check"], { FOXTRAIL_URL: cap.url, FOXTRAIL_TOKEN: "tok" });
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain(`Checked ${cap.url}/api/otel/v1/traces`);
    expect(ok.stdout).not.toContain("tok\n");
    cap.status = 401;
    const bad = await bin(["check", "--url", cap.url, "--token", "nope"], { FOXTRAIL_URL: undefined, FOXTRAIL_TOKEN: undefined });
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("401");
    const none = await bin(["check"], { FOXTRAIL_URL: undefined, FOXTRAIL_TOKEN: undefined });
    expect(none.code).toBe(1);
  });
});

describe("foxtrail-sdk env", () => {
  const s = resolveSettings({ url: "https://foxtrail.example.com", token: "ftk_live_secret", agent: "release-notes" }, {});

  it("bash and PowerShell print ready-to-paste lines that refer to FOXTRAIL_TOKEN", () => {
    const bash = envText(s, "bash");
    expect(bash).toContain("export CLAUDE_CODE_ENABLE_TELEMETRY='1'");
    expect(bash).toContain("export OTEL_EXPORTER_OTLP_LOGS_ENDPOINT='https://foxtrail.example.com/api/otel/v1/logs'");
    expect(bash).toContain('export OTEL_EXPORTER_OTLP_LOGS_HEADERS="Authorization=Bearer ${FOXTRAIL_TOKEN}"');
    expect(bash).toContain("export OTEL_RESOURCE_ATTRIBUTES='foxtrail.autonomous=true,foxtrail.agent=release-notes'");
    expect(bash).toContain("export OTEL_METRICS_EXPORTER='none'");
    const ps = envText(s, "powershell");
    expect(ps).toContain("$env:OTEL_LOGS_EXPORTER = 'otlp'");
    expect(ps).toContain('$env:OTEL_EXPORTER_OTLP_LOGS_HEADERS = "Authorization=Bearer $env:FOXTRAIL_TOKEN"');
  });

  it("Dockerfile, GitHub Actions and Kubernetes refer to a secret", () => {
    const docker = envText(s, "dockerfile");
    expect(docker).toContain('ENV OTEL_LOGS_EXPORTER="otlp"');
    expect(docker).toContain("docker run -e OTEL_EXPORTER_OTLP_LOGS_HEADERS");
    const gha = envText(s, "github-actions");
    expect(gha).toContain("env:");
    expect(gha).toContain('  OTEL_EXPORTER_OTLP_LOGS_HEADERS: "Authorization=Bearer ${{ secrets.FOXTRAIL_TOKEN }}"');
    const k8s = envText(s, "kubernetes");
    expect(k8s).toContain("secretKeyRef:");
    expect(k8s).toContain('value: "Authorization=Bearer $(FOXTRAIL_TOKEN)"');
  });

  it("no format prints the token itself", () => {
    for (const f of ["bash", "powershell", "dockerfile", "github-actions", "kubernetes"] as const) {
      expect(envText(s, f)).not.toContain("ftk_live_secret");
    }
  });

  it("the command checks its arguments", async () => {
    const o = io();
    expect(await main(["env", "--format", "yaml"], o)).toBe(2);
    expect(o.lines.err.join()).toContain("unknown format");
    process.env.FOXTRAIL_URL = "";
    expect(await main(["env"], o)).toBe(2);
    const ok = io();
    expect(await main(["env", "--url", "https://foxtrail.example.com", "--format=kubernetes", "--step", "docs"], ok)).toBe(0);
    expect(ok.lines.out.join("\n")).toContain("foxtrail.step=docs");
  });

  it("help and version", async () => {
    const o = io();
    expect(await main(["--version"], o)).toBe(0);
    expect(o.lines.out[0]).toMatch(/^\d+\.\d+\.\d+/);
    expect(await main(["help"], o)).toBe(0);
    expect(await main([], o)).toBe(2);
    expect(await main(["bogus"], o)).toBe(2);
  });
});

describe("foxtrail-sdk run", () => {
  it("knows node and claude commands", () => {
    expect(commandKind("node")).toBe("node");
    expect(commandKind("/usr/local/bin/npx")).toBe("node");
    expect(commandKind("C:\\Program Files\\nodejs\\node.exe")).toBe("node");
    expect(commandKind("tsx")).toBe("node");
    expect(commandKind("claude")).toBe("claude");
    expect(commandKind("claude.cmd")).toBe("claude");
    expect(commandKind("python")).toBe("other");
  });

  it("adds --session-id unless the arguments already pick a session", () => {
    const id = () => "00000000-0000-4000-8000-000000000001";
    expect(withSessionId(["-p", "fix the build"], id)).toEqual({ args: ["--session-id", id(), "-p", "fix the build"], sessionId: id() });
    expect(withSessionId(["--session-id", "abc", "-p", "x"], id)).toEqual({ args: ["--session-id", "abc", "-p", "x"], sessionId: "abc" });
    expect(withSessionId(["--session-id=abc"], id).sessionId).toBe("abc");
    expect(withSessionId(["--resume", "abc", "-p", "x"], id)).toEqual({ args: ["--resume", "abc", "-p", "x"], sessionId: "abc" });
    expect(withSessionId(["-r", "abc"], id).sessionId).toBe("abc");
    expect(withSessionId(["-r", "abc", "--fork-session"], id)).toEqual({ args: ["-r", "abc", "--fork-session"], sessionId: undefined });
    expect(withSessionId(["--continue", "-p", "x"], id)).toEqual({ args: ["--continue", "-p", "x"], sessionId: undefined });
    expect(withSessionId(["-c"], id).args).toEqual(["-c"]);
    expect(withSessionId(["mcp", "list"], id)).toEqual({ args: ["mcp", "list"] });
    expect(withSessionId(["-p", "--", "--resume"], id).args[0]).toBe("--session-id");
    expect(withSessionId([], id).args).toEqual(["--session-id", id()]);
  });

  it("adds the register module to NODE_OPTIONS once", () => {
    expect(withNodeOptions(undefined, "--import=foxtrail-sdk/register")).toBe("--import=foxtrail-sdk/register");
    expect(withNodeOptions("--max-old-space-size=4096", "--import=x")).toBe("--max-old-space-size=4096 --import=x");
    expect(withNodeOptions("--import=foxtrail-sdk/register", "--import=foxtrail-sdk/register")).toBe("--import=foxtrail-sdk/register");
    expect(registerFlag(tempDir())).toMatch(/^--import=file:\/\/.*\/register\.js$/);
    expect(registerFlag(tempDir(), false)).toMatch(/^--require=".*register\.cjs"$/);
    expect(registerFlag(process.cwd())).toBe("--import=foxtrail-sdk/register");
  });

  it("node commands: start before the app, exit code passed through", async () => {
    const repo = makeRepo();
    process.env.FOXTRAIL_URL = cap.url;
    process.env.FOXTRAIL_TOKEN = "tok";
    process.env.FOXTRAIL_REPO_PATH = repo.dir;
    const dir = tempDir();
    const script = join(dir, "agent.mjs");
    const out = join(dir, "node-options.txt");
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs"; import { createRequire } from "node:module";
writeFileSync(${JSON.stringify(out)}, process.env.NODE_OPTIONS ?? "");
const { trace } = createRequire(${JSON.stringify(DIST)})("@opentelemetry/api");
trace.getTracer("demo").startSpan("invoke_agent run", { attributes: { "gen_ai.operation.name": "invoke_agent" } }).end();
process.exitCode = 4;`,
    );
    const code = await run(["node", script], io());
    expect(code).toBe(4);
    expect(readFileSync(out, "utf8")).toMatch(/--import=/);
    const spans = await cap.waitFor((s) => s.some((x) => x.name === "invoke_agent run"));
    expect(spans[0].attributes["vcs.ref.head.revision"]).toBe(repo.head);
  });

  it("claude commands: telemetry environment, a session id, and the commits it made", async () => {
    const repo = makeRepo("main");
    const fake = tempDir();
    const binDir = join(fake, "bin");
    mkdirSync(binDir);
    const log = join(fake, "claude.json");
    const fakeJs = join(binDir, "fake-claude.cjs");
    writeFileSync(
      fakeJs,
      `const { writeFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), env: process.env }));
writeFileSync(${JSON.stringify(join(repo.dir, "fix.txt"))}, "fixed");
const g = (...a) => execFileSync("git", a, { cwd: ${JSON.stringify(repo.dir)}, env: { ...process.env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.com" } });
g("add", "."); g("commit", "-q", "-m", "agent fix");
process.exit(5);
`,
    );
    if (process.platform === "win32") {
      // found through PATHEXT before any real claude
      writeFileSync(join(binDir, "claude.cmd"), `@"${process.execPath}" "%~dp0fake-claude.cjs" %*\r\n`);
    } else {
      writeFileSync(join(binDir, "claude"), `#!${process.execPath}\nrequire(${JSON.stringify(fakeJs)});\n`);
      chmodSync(join(binDir, "claude"), 0o755);
    }
    process.env.PATH = `${binDir}${delimiter}${process.env.PATH}`;
    process.env.FOXTRAIL_URL = cap.url;
    process.env.FOXTRAIL_TOKEN = "tok";
    process.env.FOXTRAIL_REPO_PATH = repo.dir;
    process.env.FOXTRAIL_AGENT = "ci-fixer";
    delete process.env.OTEL_LOGS_EXPORTER;
    delete process.env.OTEL_EXPORTER_OTLP_HEADERS;
    delete process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT;
    const code = await run(["claude", "-p", "fix the failing test"], io());
    expect(code).toBe(5);
    const seen = JSON.parse(readFileSync(log, "utf8"));
    expect(seen.args.slice(0, 1)).toEqual(["--session-id"]);
    const sessionId = seen.args[1];
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen.args.slice(2)).toEqual(["-p", "fix the failing test"]);
    expect(seen.env).toMatchObject({
      CLAUDE_CODE_ENABLE_TELEMETRY: "1",
      OTEL_LOGS_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${cap.url}/api/otel/v1/logs`,
      OTEL_EXPORTER_OTLP_LOGS_HEADERS: "Authorization=Bearer tok",
    });
    expect(seen.env.OTEL_RESOURCE_ATTRIBUTES).toContain("foxtrail.agent=ci-fixer");
    expect(seen.env.NODE_OPTIONS ?? "").not.toContain("foxtrail");
    const made = git(repo.dir, "rev-parse", "HEAD");
    const spans = await cap.waitFor((s) => s.some((x) => x.name === "foxtrail.refs"));
    const refs = spans.filter((x) => x.name === "foxtrail.refs");
    expect(refs.at(-1)!.attributes).toMatchObject({ "session.id": sessionId, "foxtrail.harness": "claude_code", "vcs.ref.head.revision": made, "vcs.ref.head.name": "main" });
  });

  it("other commands run unchanged; a missing command is 127", async () => {
    process.env.FOXTRAIL_URL = cap.url;
    process.env.FOXTRAIL_TOKEN = "tok";
    expect(await run([process.execPath, "-e", "process.exit(3)"], io())).toBe(3);
    const o = io();
    expect(await run(["definitely-not-a-command-acme"], o)).toBe(127);
    expect(o.lines.err.join()).toContain("could not run");
    expect(await run([], io())).toBe(2);
  });

  it("without settings: runs the command anyway and says why nothing is sent", async () => {
    delete process.env.FOXTRAIL_URL;
    delete process.env.FOXTRAIL_TOKEN;
    const o = io();
    expect(await run([process.execPath, "-e", "process.exit(0)"], o)).toBe(0);
    expect(o.lines.err.join()).toContain("without Foxtrail");
  });

  // Windows has no SIGTERM a process can catch.
  it.skipIf(process.platform === "win32")("forwards SIGTERM to the command and ends the way it did", async () => {
    const env = { FOXTRAIL_URL: cap.url, FOXTRAIL_TOKEN: "tok" };
    const handled = await bin(["run", "node", "-e", "process.on('SIGTERM', () => process.exit(9)); setInterval(() => {}, 1000)"], env, { killAfterMs: 700 });
    expect(handled.code).toBe(9);
    // no handler of the app's: the command ends by SIGTERM, and so does foxtrail-sdk
    const killed = await bin(["run", "--", "node", "-e", "setInterval(() => {}, 1000)"], env, { killAfterMs: 700 });
    expect(killed.signal).toBe("SIGTERM");
  });
});
