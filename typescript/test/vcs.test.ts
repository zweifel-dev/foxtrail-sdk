import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Reader, Repo, ciRefs, cleanUrl, discover, remoteUrl } from "../src/vcs.js";
import { commit, git, makeRepo, tempDir } from "./helpers/fixtures.js";

const NO_CI = {};

describe("cleanUrl", () => {
  it("removes credentials, query and fragment", () => {
    expect(cleanUrl("https://bot:s3cret@github.com/acme/orders.git")).toBe("https://github.com/acme/orders.git");
    expect(cleanUrl("https://x-access-token:ghs_abc@github.com/acme/orders")).toBe("https://github.com/acme/orders");
    expect(cleanUrl("https://gitlab.example.com:8443/acme/orders.git?private_token=x#frag")).toBe("https://gitlab.example.com:8443/acme/orders.git");
    expect(cleanUrl("ssh://git@github.com/acme/orders.git")).toBe("ssh://github.com/acme/orders.git");
  });

  it("turns scp-style remotes into ssh URLs", () => {
    expect(cleanUrl("git@github.com:acme/orders.git")).toBe("ssh://github.com/acme/orders.git");
    expect(cleanUrl("github.com:acme/orders")).toBe("ssh://github.com/acme/orders");
  });

  it("does not report local paths", () => {
    expect(cleanUrl("/home/dev/orders.git")).toBeUndefined();
    expect(cleanUrl("../orders")).toBeUndefined();
    expect(cleanUrl("C:\\work\\orders")).toBeUndefined();
    expect(cleanUrl("file:///home/dev/orders.git")).toBeUndefined();
    expect(cleanUrl("")).toBeUndefined();
    expect(cleanUrl(undefined)).toBeUndefined();
  });
});

describe("remoteUrl", () => {
  it("prefers origin, else the first remote", () => {
    const cfg = `[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://github.com/acme/upstream.git\n[remote "origin"]\n\turl = "git@github.com:acme/orders.git"\n`;
    expect(remoteUrl(cfg)).toBe("git@github.com:acme/orders.git");
    expect(remoteUrl(`[remote "fork"]\n  url = https://example.com/fork.git\n`)).toBe("https://example.com/fork.git");
    expect(remoteUrl("[core]\n")).toBeUndefined();
  });
});

describe("reading a working copy", () => {
  it("reads branch, head and the origin URL without credentials", () => {
    const { dir, head } = makeRepo("main");
    const refs = new Reader(dir, NO_CI).refs();
    expect(refs).toEqual({ repositoryUrl: "https://github.com/acme/orders.git", branch: "main", head });
  });

  it("finds the repository from a sub-folder", () => {
    const { dir, head } = makeRepo();
    const sub = join(dir, "src", "agents");
    mkdirSync(sub, { recursive: true });
    expect(new Reader(sub, NO_CI).refs().head).toBe(head);
  });

  it("sees new commits and branch switches (stat cache)", () => {
    const { dir } = makeRepo();
    const r = new Reader(dir, NO_CI);
    const repo = discover(dir, NO_CI) as Repo;
    const first = repo.refs();
    expect(repo.refs()).toBe(first); // unchanged files: cached, not read again
    const next = commit(dir, "second");
    expect(r.refs().head).toBe(next);
    git(dir, "checkout", "-q", "-b", "fix/invoice-rounding");
    expect(r.refs().branch).toBe("fix/invoice-rounding");
    const third = commit(dir, "third");
    expect(r.refs()).toMatchObject({ branch: "fix/invoice-rounding", head: third });
    expect(repo.refs()).not.toBe(first);
  });

  it("reads packed refs", () => {
    const { dir, head } = makeRepo();
    git(dir, "pack-refs", "--all", "--prune");
    rmSync(join(dir, ".git", "refs", "heads", "main"), { force: true });
    expect(new Reader(dir, NO_CI).refs()).toMatchObject({ branch: "main", head });
  });

  it("reads a detached HEAD", () => {
    const { dir, head } = makeRepo();
    commit(dir, "later");
    git(dir, "checkout", "-q", "--detach", head);
    const refs = new Reader(dir, NO_CI).refs();
    expect(refs.head).toBe(head);
    expect(refs.branch).toBeUndefined();
  });

  it("reads a linked worktree (.git file and commondir)", () => {
    const { dir } = makeRepo();
    const wt = join(tempDir("foxtrail-wt-"), "orders-hotfix");
    git(dir, "worktree", "add", "-q", "-b", "hotfix/orders", wt);
    const madeInWorktree = commit(wt, "hotfix");
    const refs = new Reader(wt, NO_CI).refs();
    expect(refs).toEqual({ repositoryUrl: "https://github.com/acme/orders.git", branch: "hotfix/orders", head: madeInWorktree });
    const repo = discover(wt, NO_CI) as Repo;
    expect(repo.gitDir).not.toBe(repo.commonDir);
    // the main checkout is unaffected
    expect(new Reader(dir, NO_CI).refs().branch).toBe("main");
  });

  it("follows a symbolic ref chain and handles hand-made git folders", () => {
    const dir = tempDir();
    const gitDir = join(dir, ".git");
    mkdirSync(join(gitDir, "refs", "heads"), { recursive: true });
    const sha = "a".repeat(40);
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/alias\n");
    writeFileSync(join(gitDir, "refs", "heads", "alias"), "ref: refs/heads/trunk\n");
    writeFileSync(join(gitDir, "packed-refs"), `# pack-refs with: peeled\n${sha} refs/heads/trunk\n^${"b".repeat(40)}\n`);
    writeFileSync(join(gitDir, "config"), `[remote "origin"]\n\turl = git@gitlab.example.com:acme/orders.git\n`);
    expect(new Reader(dir, NO_CI).refs()).toEqual({ repositoryUrl: "ssh://gitlab.example.com/acme/orders.git", branch: "alias", head: sha });
  });

  it("gives nothing outside a repository and never throws", () => {
    const dir = tempDir();
    expect(new Reader(dir, NO_CI).refs()).toEqual({ repositoryUrl: undefined, branch: undefined, head: undefined });
    expect(new Reader("/definitely/not/here", NO_CI).refs()).toBeTypeOf("object");
  });

  it("notices a repository created after the first look (after a pause)", () => {
    const dir = tempDir();
    const r = new Reader(dir, NO_CI);
    expect(r.refs().head).toBeUndefined();
    git(dir, "init", "-q", "-b", "main");
    // within the pause: still none
    expect(r.refs().head).toBeUndefined();
    (r as unknown as { missedAt: number }).missedAt = Date.now() - 60_000;
    expect(r.refs().branch).toBe("main");
  });
});

const SHA = "0123456789abcdef0123456789abcdef01234567";

describe("CI variables", () => {
  it("GitHub Actions: pull request branch from GITHUB_HEAD_REF", () => {
    expect(
      ciRefs({ GITHUB_ACTIONS: "true", GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "acme/orders", GITHUB_HEAD_REF: "feature/x", GITHUB_REF: "refs/pull/7/merge", GITHUB_SHA: SHA }),
    ).toEqual({ repositoryUrl: "https://github.com/acme/orders", branch: "feature/x", head: SHA });
  });

  it("GitHub Actions: push branch from GITHUB_REF; tags give no branch", () => {
    expect(ciRefs({ GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "acme/orders", GITHUB_REF: "refs/heads/main", GITHUB_SHA: SHA }).branch).toBe("main");
    expect(ciRefs({ GITHUB_ACTIONS: "true", GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: "dev" }).branch).toBe("dev");
    expect(ciRefs({ GITHUB_ACTIONS: "true", GITHUB_REF: "refs/tags/v1", GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v1" }).branch).toBeUndefined();
  });

  it("GitLab CI", () => {
    expect(ciRefs({ GITLAB_CI: "true", CI_PROJECT_URL: "https://gitlab.example.com/acme/orders", CI_COMMIT_BRANCH: "main", CI_COMMIT_SHA: SHA })).toEqual({
      repositoryUrl: "https://gitlab.example.com/acme/orders",
      branch: "main",
      head: SHA,
    });
    expect(ciRefs({ GITLAB_CI: "true", CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: "mr-branch", CI_COMMIT_REF_NAME: "x" }).branch).toBe("mr-branch");
    expect(ciRefs({ GITLAB_CI: "true", CI_COMMIT_TAG: "v1", CI_COMMIT_REF_NAME: "v1" }).branch).toBeUndefined();
  });

  it("Azure Pipelines", () => {
    expect(
      ciRefs({ TF_BUILD: "True", BUILD_REPOSITORY_URI: "https://acme@dev.azure.com/acme/orders/_git/orders", BUILD_SOURCEBRANCH: "refs/heads/release/2", BUILD_SOURCEVERSION: SHA }),
    ).toEqual({ repositoryUrl: "https://dev.azure.com/acme/orders/_git/orders", branch: "release/2", head: SHA });
    expect(ciRefs({ TF_BUILD: "True", SYSTEM_PULLREQUEST_SOURCEBRANCH: "refs/heads/feature/y", BUILD_SOURCEBRANCH: "refs/pull/3/merge" }).branch).toBe("feature/y");
  });

  it("Bitbucket Pipelines", () => {
    expect(ciRefs({ BITBUCKET_BUILD_NUMBER: "9", BITBUCKET_GIT_HTTP_ORIGIN: "http://bitbucket.org/acme/orders", BITBUCKET_BRANCH: "main", BITBUCKET_COMMIT: SHA })).toEqual({
      repositoryUrl: "http://bitbucket.org/acme/orders",
      branch: "main",
      head: SHA,
    });
  });

  it("Jenkins", () => {
    expect(ciRefs({ JENKINS_URL: "https://ci.example.com/", GIT_URL: "https://ci:token@github.com/acme/orders.git", GIT_BRANCH: "origin/main", GIT_COMMIT: SHA })).toEqual({
      repositoryUrl: "https://github.com/acme/orders.git",
      branch: "main",
      head: SHA,
    });
    expect(ciRefs({ JENKINS_URL: "x", CHANGE_BRANCH: "feature/z", GIT_BRANCH: "PR-4" }).branch).toBe("feature/z");
  });

  it("CircleCI and Buildkite", () => {
    expect(ciRefs({ CIRCLECI: "true", CIRCLE_REPOSITORY_URL: "git@github.com:acme/orders.git", CIRCLE_BRANCH: "main", CIRCLE_SHA1: SHA })).toEqual({
      repositoryUrl: "ssh://github.com/acme/orders.git",
      branch: "main",
      head: SHA,
    });
    expect(ciRefs({ BUILDKITE: "true", BUILDKITE_REPO: "https://github.com/acme/orders.git", BUILDKITE_BRANCH: "main", BUILDKITE_COMMIT: SHA })).toEqual({
      repositoryUrl: "https://github.com/acme/orders.git",
      branch: "main",
      head: SHA,
    });
  });

  it("ignores values that are not commits", () => {
    expect(ciRefs({ BUILDKITE: "true", BUILDKITE_COMMIT: "HEAD" }).head).toBeUndefined();
    expect(ciRefs({})).toEqual({});
  });

  it("fills a detached CI checkout's branch from CI, keeping the checked-out head", () => {
    const { dir, head } = makeRepo();
    git(dir, "checkout", "-q", "--detach");
    const env = { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "acme/orders", GITHUB_HEAD_REF: "feature/pr", GITHUB_SHA: SHA };
    expect(new Reader(dir, env).refs()).toEqual({ repositoryUrl: "https://github.com/acme/orders.git", branch: "feature/pr", head });
  });

  it("uses CI variables when there is no working copy", () => {
    const env = { CIRCLECI: "true", CIRCLE_REPOSITORY_URL: "https://github.com/acme/orders", CIRCLE_BRANCH: "main", CIRCLE_SHA1: SHA };
    expect(new Reader(tempDir(), env).refs()).toEqual({ repositoryUrl: "https://github.com/acme/orders", branch: "main", head: SHA });
  });
});
