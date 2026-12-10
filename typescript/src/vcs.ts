/**
 * Which repository, branch and commit the process works on.
 *
 * Read from the working copy's git folder with plain file reads (no `git`
 * subprocess): the `.git` folder or a worktree's `.git` file, `commondir`,
 * `HEAD` (a branch or a detached commit), loose refs and `packed-refs`, and
 * the `origin` remote in `config`. When there is no git folder, or HEAD is
 * detached (CI checkouts often are), the CI system's variables fill in what
 * is missing: GitHub Actions, GitLab CI, Azure Pipelines, Bitbucket
 * Pipelines, Jenkins, CircleCI and Buildkite.
 *
 * Reads are cached by the files' stat results, so reading the refs at the
 * end of every span costs a handful of `fs.statSync` calls.
 */
import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export interface Refs {
  /** Remote URL with credentials removed, e.g. `https://github.com/acme/orders`. */
  repositoryUrl?: string;
  /** Branch name, e.g. `main`. Missing on a detached checkout outside CI. */
  branch?: string;
  /** Commit checked out (40 or 64 hex characters). */
  head?: string;
}

type Env = Record<string, string | undefined>;

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SCP = /^(?:[^@/:]+@)?([^@/:]+):(?!\/\/)(.+)$/;
const MISS_TTL_MS = 5000;

function fill(a: Refs, b: Refs): Refs {
  return {
    repositoryUrl: a.repositoryUrl ?? b.repositoryUrl,
    branch: a.branch ?? b.branch,
    head: a.head ?? b.head,
  };
}

/**
 * A remote URL with user name, password or token, query and fragment
 * removed. `git@host:owner/name.git` becomes `ssh://host/owner/name.git`.
 * Local paths are not reported (they can name the user's folders).
 */
export function cleanUrl(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  const v = url.trim();
  if (!v) return undefined;
  if (v.includes("://")) {
    let parsed: URL;
    try {
      parsed = new URL(v);
    } catch {
      return undefined;
    }
    if (parsed.protocol === "file:") return undefined;
    if (!parsed.hostname) return undefined;
    const port = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${parsed.hostname}${port}${parsed.pathname === "/" && !v.endsWith("/") ? "" : parsed.pathname}`;
  }
  const m = SCP.exec(v);
  if (m && !/^[/.~]/.test(v) && !/^[A-Za-z]:[\\/]/.test(v)) {
    return `ssh://${m[1]}/${m[2].replace(/^\/+/, "")}`;
  }
  return undefined;
}

function sha(value: string | undefined | null): string | undefined {
  const v = (value ?? "").trim().toLowerCase();
  return SHA.test(v) ? v : undefined;
}

function branchOf(ref: string | undefined | null): string | undefined {
  let r = (ref ?? "").trim();
  for (const prefix of ["refs/heads/", "origin/"]) {
    if (r.startsWith(prefix)) r = r.slice(prefix.length);
  }
  if (!r || r.startsWith("refs/") || r === "HEAD") return undefined;
  return r;
}

function read(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function stamp(path: string): string {
  try {
    const st = statSync(path, { bigint: true });
    return `${st.mtimeNs}:${st.size}:${st.ino}`;
  } catch {
    return "-";
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The `origin` remote's URL from a git config file (else the first remote's). */
export function remoteUrl(configText: string): string | undefined {
  let section: string | undefined;
  const found = new Map<string, string>();
  for (const raw of configText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === "#" || line[0] === ";") continue;
    if (line.startsWith("[")) {
      const m = /^\[\s*remote\s+"((?:[^"\\]|\\.)*)"\s*\]/i.exec(line);
      section = m ? m[1] : undefined;
      continue;
    }
    if (section === undefined) continue;
    const eq = line.indexOf("=");
    if (eq < 0 || line.slice(0, eq).trim().toLowerCase() !== "url") continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && value[0] === '"' && value[value.length - 1] === '"') value = value.slice(1, -1);
    if (!found.has(section)) found.set(section, value);
  }
  if (found.has("origin")) return found.get("origin");
  const first = found.values().next();
  return first.done ? undefined : first.value;
}

/** A git working copy, read lazily and cached by stat results. */
export class Repo {
  readonly gitDir: string;
  readonly commonDir: string;
  private sig: string | undefined;
  private refName: string | undefined;
  private cached: Refs = {};

  constructor(gitDir: string, commonDir?: string) {
    this.gitDir = gitDir;
    this.commonDir = commonDir ?? gitDir;
  }

  private paths(refName: string | undefined): string[] {
    const out = [join(this.gitDir, "HEAD")];
    if (refName) {
      out.push(join(this.gitDir, ...refName.split("/")));
      out.push(join(this.commonDir, ...refName.split("/")));
    }
    out.push(join(this.commonDir, "packed-refs"));
    out.push(join(this.commonDir, "config"));
    return out;
  }

  private signature(refName: string | undefined): string {
    return this.paths(refName).map(stamp).join("|");
  }

  refs(): Refs {
    if (this.sig !== undefined && this.signature(this.refName) === this.sig) return this.cached;
    const headText = (read(join(this.gitDir, "HEAD")) ?? "").trim();
    const refName = headText.startsWith("ref:") ? headText.slice(4).trim() : undefined;
    // Stat before reading: a change after this point shows up as a
    // different signature on the next call.
    const sig = this.signature(refName);
    this.cached = this.readRefs(headText, refName);
    this.refName = refName;
    this.sig = sig;
    return this.cached;
  }

  private resolveRef(name: string): string | undefined {
    let refName = name;
    for (let depth = 0; depth < 5; depth++) {
      let next: string | undefined;
      let found = false;
      for (const base of [this.gitDir, this.commonDir]) {
        const text = read(join(base, ...refName.split("/")));
        if (text === undefined) continue;
        found = true;
        const t = text.trim();
        if (t.startsWith("ref:")) {
          next = t.slice(4).trim();
          break;
        }
        return sha(t);
      }
      if (next) {
        refName = next;
        continue;
      }
      if (!found) {
        const packed = read(join(this.commonDir, "packed-refs")) ?? "";
        for (const line of packed.split(/\r?\n/)) {
          if (!line || line[0] === "#" || line[0] === "^") continue;
          const space = line.indexOf(" ");
          if (space < 0) continue;
          if (line.slice(space + 1).trim() === refName) return sha(line.slice(0, space));
        }
      }
      return undefined;
    }
    return undefined;
  }

  private readRefs(headText: string, refName: string | undefined): Refs {
    const config = read(join(this.commonDir, "config")) ?? "";
    const repositoryUrl = cleanUrl(remoteUrl(config));
    if (refName) return { repositoryUrl, branch: branchOf(refName), head: this.resolveRef(refName) };
    return { repositoryUrl, head: sha(headText) };
  }
}

function gitDirAt(folder: string): [string, string] | undefined {
  const dotGit = join(folder, ".git");
  let gitDir: string;
  if (isDir(dotGit)) {
    gitDir = dotGit;
  } else if (isFile(dotGit)) {
    const text = (read(dotGit) ?? "").trim();
    if (!text.startsWith("gitdir:")) return undefined;
    const target = text.slice("gitdir:".length).trim();
    gitDir = isAbsolute(target) ? target : resolve(folder, target);
    if (!isDir(gitDir)) return undefined;
  } else {
    return undefined;
  }
  if (!isFile(join(gitDir, "HEAD"))) return undefined;
  const common = (read(join(gitDir, "commondir")) ?? "").trim();
  return [gitDir, common ? resolve(gitDir, common) : gitDir];
}

/** The repository containing `start` (searching upward). */
export function discover(start: string, env: Env = process.env): Repo | undefined {
  const envGitDir = env.GIT_DIR;
  if (envGitDir && isFile(join(envGitDir, "HEAD"))) {
    const common = (read(join(envGitDir, "commondir")) ?? "").trim();
    return new Repo(envGitDir, common ? resolve(envGitDir, common) : undefined);
  }
  let folder = resolve(start);
  for (;;) {
    const found = gitDirAt(folder);
    if (found) return new Repo(found[0], found[1]);
    const parent = dirname(folder);
    if (parent === folder) return undefined;
    folder = parent;
  }
}

/** Repository, branch and commit from the CI system's variables. */
export function ciRefs(env: Env = process.env): Refs {
  const get = (k: string): string | undefined => {
    const v = (env[k] ?? "").trim();
    return v === "" ? undefined : v;
  };
  if (get("GITHUB_ACTIONS")) {
    const repo = get("GITHUB_REPOSITORY")
      ? `${(get("GITHUB_SERVER_URL") ?? "https://github.com").replace(/\/+$/, "")}/${get("GITHUB_REPOSITORY")}`
      : undefined;
    let branch = get("GITHUB_HEAD_REF");
    if (!branch) {
      const ref = get("GITHUB_REF") ?? "";
      if (ref.startsWith("refs/heads/")) branch = ref.slice("refs/heads/".length);
      else if (get("GITHUB_REF_TYPE") === "branch") branch = get("GITHUB_REF_NAME");
    }
    return { repositoryUrl: cleanUrl(repo), branch, head: sha(get("GITHUB_SHA")) };
  }
  if (get("GITLAB_CI")) {
    return {
      repositoryUrl: cleanUrl(get("CI_PROJECT_URL") ?? get("CI_REPOSITORY_URL")),
      branch:
        get("CI_MERGE_REQUEST_SOURCE_BRANCH_NAME") ??
        get("CI_COMMIT_BRANCH") ??
        (get("CI_COMMIT_TAG") ? undefined : get("CI_COMMIT_REF_NAME")),
      head: sha(get("CI_COMMIT_SHA")),
    };
  }
  if (get("TF_BUILD")) {
    return {
      repositoryUrl: cleanUrl(get("BUILD_REPOSITORY_URI")),
      branch: branchOf(get("SYSTEM_PULLREQUEST_SOURCEBRANCH") ?? get("BUILD_SOURCEBRANCH")),
      head: sha(get("BUILD_SOURCEVERSION")),
    };
  }
  if (get("BITBUCKET_BUILD_NUMBER") || get("BITBUCKET_COMMIT")) {
    return {
      repositoryUrl: cleanUrl(get("BITBUCKET_GIT_HTTP_ORIGIN") ?? get("BITBUCKET_GIT_SSH_ORIGIN")),
      branch: get("BITBUCKET_BRANCH"),
      head: sha(get("BITBUCKET_COMMIT")),
    };
  }
  if (get("JENKINS_URL") || get("JENKINS_HOME")) {
    return {
      repositoryUrl: cleanUrl(get("GIT_URL") ?? get("GIT_URL_1")),
      branch: get("CHANGE_BRANCH") ?? branchOf(get("GIT_BRANCH")) ?? get("BRANCH_NAME"),
      head: sha(get("GIT_COMMIT")),
    };
  }
  if (get("CIRCLECI")) {
    return { repositoryUrl: cleanUrl(get("CIRCLE_REPOSITORY_URL")), branch: get("CIRCLE_BRANCH"), head: sha(get("CIRCLE_SHA1")) };
  }
  if (get("BUILDKITE")) {
    return { repositoryUrl: cleanUrl(get("BUILDKITE_REPO")), branch: get("BUILDKITE_BRANCH"), head: sha(get("BUILDKITE_COMMIT")) };
  }
  return {};
}

/**
 * Refs for a folder: git first, CI variables for the gaps. Repository
 * discovery is cached; a folder with no repository is looked at again after
 * a few seconds (a `git init` or `git clone` during the run).
 */
export class Reader {
  readonly path: string;
  private readonly env: Env;
  private repo: Repo | undefined;
  private missedAt: number | undefined;
  private ci: Refs | undefined;

  constructor(path?: string, env: Env = process.env) {
    this.path = resolve(path ?? process.cwd());
    this.env = env;
  }

  private find(): Repo | undefined {
    if (this.repo) return this.repo;
    const now = Date.now();
    if (this.missedAt !== undefined && now - this.missedAt < MISS_TTL_MS) return undefined;
    this.repo = discover(this.path, this.env);
    if (!this.repo) this.missedAt = now;
    return this.repo;
  }

  refs(): Refs {
    try {
      if (!this.ci) this.ci = ciRefs(this.env);
      const repo = this.find();
      const found = repo ? repo.refs() : {};
      if (found.head && !found.branch) {
        // Detached checkout: the CI's branch names it, not its commit
        // (a pull request build checks out a merge commit).
        return fill(found, { ...this.ci, head: undefined });
      }
      return fill(found, this.ci);
    } catch {
      return {};
    }
  }
}

const readers = new Map<string, Reader>();

/** A shared `Reader` for `path` (default: the current folder). */
export function reader(path?: string): Reader {
  const key = resolve(path ?? process.cwd());
  let found = readers.get(key);
  if (!found) {
    found = new Reader(key);
    readers.set(key, found);
  }
  return found;
}

/** Repository, branch and head for `path` (default: the current folder). Never throws. */
export function readRefs(path?: string): Refs {
  try {
    return reader(path).refs();
  } catch {
    return {};
  }
}
