import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tempDir } from "./fixtures.js";

export const DIST = fileURLToPath(new URL("../../dist/", import.meta.url));
export const DIST_URL = pathToFileURL(DIST).href;

export interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  ms: number;
}

/** Run a script (its text gets `PKG` replaced by the built package's file URL). */
export function runScript(
  source: string,
  opts: { env?: Record<string, string | undefined>; args?: string[]; ext?: string; cwd?: string; timeoutMs?: number; nodeArgs?: string[] } = {},
): Promise<ChildResult> {
  const dir = opts.cwd ?? tempDir("foxtrail-child-");
  const file = join(dir, `script${opts.ext ?? ".mjs"}`);
  writeFileSync(file, source.replaceAll("PKG", DIST_URL).replaceAll("DISTDIR", JSON.stringify(DIST).slice(1, -1)));
  const env: Record<string, string | undefined> = { ...process.env, FOXTRAIL_URL: undefined, FOXTRAIL_TOKEN: undefined, FOXTRAIL_REPO_PATH: undefined, FOXTRAIL_DEBUG: undefined, ...opts.env };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...(opts.nodeArgs ?? []), file, ...(opts.args ?? [])], { cwd: dir, env: env as NodeJS.ProcessEnv });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`child timed out\n${stdout}\n${stderr}`));
    }, opts.timeoutMs ?? 20000);
    child.on("exit", (code, signal) => {
      clearTimeout(t);
      resolve({ code, signal, stdout, stderr, ms: Date.now() - started });
    });
  });
}
