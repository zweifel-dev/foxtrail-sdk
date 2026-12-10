import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function tempDir(prefix = "foxtrail-trail-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Acme Bot",
      GIT_AUTHOR_EMAIL: "bot@example.com",
      GIT_COMMITTER_NAME: "Acme Bot",
      GIT_COMMITTER_EMAIL: "bot@example.com",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    },
  }).trim();
}

/** A repository with one commit on `main` and an `origin` remote with credentials in its URL. */
export function makeRepo(branch = "main"): { dir: string; head: string } {
  const dir = tempDir("foxtrail-repo-");
  git(dir, "init", "-q", "-b", branch);
  git(dir, "remote", "add", "origin", "https://bot:s3cret@github.com/acme/orders.git");
  writeFileSync(join(dir, "README.md"), "orders\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  return { dir, head: git(dir, "rev-parse", "HEAD") };
}

export function commit(dir: string, message = "change"): string {
  writeFileSync(join(dir, `${message.replace(/\W+/g, "-")}-${Date.now()}.txt`), message);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

export function ensureDir(p: string): string {
  mkdirSync(p, { recursive: true });
  return p;
}
