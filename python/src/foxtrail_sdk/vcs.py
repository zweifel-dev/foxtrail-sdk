"""Which repository, branch and commit a process works on.

Read from the working copy's git folder with plain file reads (no `git`
subprocess): the `.git` folder or a worktree's `.git` file, `commondir`,
`HEAD` (a branch or a detached commit), loose refs and `packed-refs`, and
the `origin` remote in `config`. When there is no git folder, or HEAD is
detached (CI checkouts often are), the CI system's variables fill in what
is missing: GitHub Actions, GitLab CI, Azure Pipelines, Bitbucket
Pipelines, Jenkins, CircleCI and Buildkite.

Reads are cached by the files' stat results, so calling `refs()` at the
end of every span costs a handful of `os.stat` calls.
"""

from __future__ import annotations

import os
import re
import threading
import time
from dataclasses import dataclass, replace
from typing import Dict, List, Mapping, Optional, Tuple
from urllib.parse import urlsplit, urlunsplit

SHA = re.compile(r"^[0-9a-f]{40}([0-9a-f]{24})?$")
_SCP = re.compile(r"^(?:[^@/:]+@)?([^@/:]+):(?!//)(.+)$")
_MISS_TTL = 5.0


@dataclass(frozen=True)
class Refs:
    repository_url: Optional[str] = None
    branch: Optional[str] = None
    head: Optional[str] = None

    def fill(self, other: "Refs") -> "Refs":
        """These refs, with gaps filled from `other`."""
        return Refs(
            self.repository_url or other.repository_url,
            self.branch or other.branch,
            self.head or other.head,
        )


def clean_url(url: Optional[str]) -> Optional[str]:
    """A remote URL with user name, password or token, query and fragment
    removed. `git@host:owner/name.git` becomes `ssh://host/owner/name.git`.
    Local paths are not reported (they can name the user's folders)."""
    if not url:
        return None
    url = url.strip()
    if not url:
        return None
    if "://" in url:
        try:
            parts = urlsplit(url)
        except ValueError:
            return None
        if parts.scheme.lower() == "file":
            return None
        host = parts.netloc.rsplit("@", 1)[-1]
        if not host:
            return None
        return urlunsplit((parts.scheme, host, parts.path, "", ""))
    m = _SCP.match(url)
    if m and not url.startswith(("/", ".", "~")) and not re.match(r"^[A-Za-z]:[\\/]", url):
        return f"ssh://{m.group(1)}/{m.group(2).lstrip('/')}"
    return None


def _sha(value: Optional[str]) -> Optional[str]:
    value = (value or "").strip().lower()
    return value if SHA.match(value) else None


def _branch(ref: Optional[str]) -> Optional[str]:
    ref = (ref or "").strip()
    for prefix in ("refs/heads/", "origin/"):
        if ref.startswith(prefix):
            ref = ref[len(prefix):]
    if not ref or ref.startswith("refs/") or ref == "HEAD":
        return None
    return ref


def _read(path: str) -> Optional[str]:
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return None


def _stat(path: str) -> Optional[Tuple[int, int, int]]:
    try:
        st = os.stat(path)
    except OSError:
        return None
    return (st.st_mtime_ns, st.st_size, st.st_ino)


def remote_url(config_text: str) -> Optional[str]:
    """The `origin` remote's URL from a git config file (else the first
    remote's)."""
    section = None
    found: Dict[str, str] = {}
    order: List[str] = []
    for raw in config_text.splitlines():
        line = raw.strip()
        if not line or line[0] in "#;":
            continue
        if line.startswith("["):
            m = re.match(r'^\[\s*remote\s+"((?:[^"\\]|\\.)*)"\s*\]', line, re.IGNORECASE)
            section = m.group(1) if m else None
            continue
        if section is None:
            continue
        key, sep, value = line.partition("=")
        if not sep or key.strip().lower() != "url":
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] == '"':
            value = value[1:-1]
        if section not in found:
            found[section] = value
            order.append(section)
    if "origin" in found:
        return found["origin"]
    return found[order[0]] if order else None


class Repo:
    """A git working copy, read lazily and cached by stat results."""

    def __init__(self, git_dir: str, common_dir: Optional[str] = None):
        self.git_dir = git_dir
        self.common_dir = common_dir or git_dir
        self._lock = threading.Lock()
        self._sig: Optional[tuple] = None
        self._ref_name: Optional[str] = None
        self._cached = Refs()

    def _paths(self, ref_name: Optional[str]) -> List[str]:
        paths = [os.path.join(self.git_dir, "HEAD")]
        if ref_name:
            paths.append(os.path.join(self.git_dir, *ref_name.split("/")))
            paths.append(os.path.join(self.common_dir, *ref_name.split("/")))
        paths.append(os.path.join(self.common_dir, "packed-refs"))
        paths.append(os.path.join(self.common_dir, "config"))
        return paths

    def refs(self) -> Refs:
        with self._lock:
            sig = tuple(_stat(p) for p in self._paths(self._ref_name))
            if sig == self._sig:
                return self._cached
            head_text = (_read(os.path.join(self.git_dir, "HEAD")) or "").strip()
            ref_name = head_text[4:].strip() if head_text.startswith("ref:") else None
            # Stat before reading: a change after this point shows up as a
            # different signature on the next call.
            sig = tuple(_stat(p) for p in self._paths(ref_name))
            self._cached = self._read(head_text, ref_name)
            self._ref_name, self._sig = ref_name, sig
            return self._cached

    def _resolve(self, ref_name: str) -> Optional[str]:
        for _ in range(5):
            for base in (self.git_dir, self.common_dir):
                text = _read(os.path.join(base, *ref_name.split("/")))
                if text is not None:
                    text = text.strip()
                    if text.startswith("ref:"):
                        ref_name = text[4:].strip()
                        break
                    return _sha(text)
            else:
                packed = _read(os.path.join(self.common_dir, "packed-refs")) or ""
                for line in packed.splitlines():
                    if not line or line[0] in "#^":
                        continue
                    sha, _, name = line.partition(" ")
                    if name.strip() == ref_name:
                        return _sha(sha)
                return None
        return None

    def _read(self, head_text: str, ref_name: Optional[str]) -> Refs:
        if ref_name:
            branch, head = _branch(ref_name), self._resolve(ref_name)
        else:
            branch, head = None, _sha(head_text)
        config = _read(os.path.join(self.common_dir, "config")) or ""
        return Refs(clean_url(remote_url(config)), branch, head)


def _git_dir_at(folder: str) -> Optional[Tuple[str, str]]:
    """(git dir, common dir) when `folder` holds a `.git` folder or file."""
    dot_git = os.path.join(folder, ".git")
    if os.path.isdir(dot_git):
        git_dir = dot_git
    elif os.path.isfile(dot_git):
        text = (_read(dot_git) or "").strip()
        if not text.startswith("gitdir:"):
            return None
        target = text[len("gitdir:"):].strip()
        git_dir = os.path.normpath(os.path.join(folder, target))
        if not os.path.isdir(git_dir):
            return None
    else:
        return None
    if not os.path.isfile(os.path.join(git_dir, "HEAD")):
        return None
    common = (_read(os.path.join(git_dir, "commondir")) or "").strip()
    common_dir = os.path.normpath(os.path.join(git_dir, common)) if common else git_dir
    return git_dir, common_dir


def discover(start: str) -> Optional[Repo]:
    """The repository containing `start` (searching upward)."""
    env_git_dir = os.environ.get("GIT_DIR")
    if env_git_dir and os.path.isfile(os.path.join(env_git_dir, "HEAD")):
        common = (_read(os.path.join(env_git_dir, "commondir")) or "").strip()
        return Repo(env_git_dir, os.path.normpath(os.path.join(env_git_dir, common)) if common else None)
    folder = os.path.abspath(start)
    while True:
        found = _git_dir_at(folder)
        if found:
            return Repo(*found)
        parent = os.path.dirname(folder)
        if parent == folder:
            return None
        folder = parent


def ci_refs(environ: Optional[Mapping[str, str]] = None) -> Refs:
    """Repository, branch and commit from the CI system's variables."""
    env = os.environ if environ is None else environ
    get = lambda k: (env.get(k) or "").strip() or None  # noqa: E731
    if get("GITHUB_ACTIONS"):
        repo = None
        if get("GITHUB_REPOSITORY"):
            repo = f"{(get('GITHUB_SERVER_URL') or 'https://github.com').rstrip('/')}/{get('GITHUB_REPOSITORY')}"
        branch = get("GITHUB_HEAD_REF")
        if not branch:
            ref = get("GITHUB_REF") or ""
            if ref.startswith("refs/heads/"):
                branch = ref[len("refs/heads/"):]
            elif get("GITHUB_REF_TYPE") == "branch":
                branch = get("GITHUB_REF_NAME")
        return Refs(clean_url(repo), branch, _sha(get("GITHUB_SHA")))
    if get("GITLAB_CI"):
        return Refs(
            clean_url(get("CI_PROJECT_URL") or get("CI_REPOSITORY_URL")),
            get("CI_MERGE_REQUEST_SOURCE_BRANCH_NAME") or get("CI_COMMIT_BRANCH")
            or (None if get("CI_COMMIT_TAG") else get("CI_COMMIT_REF_NAME")),
            _sha(get("CI_COMMIT_SHA")),
        )
    if get("TF_BUILD"):
        return Refs(
            clean_url(get("BUILD_REPOSITORY_URI")),
            _branch(get("SYSTEM_PULLREQUEST_SOURCEBRANCH") or get("BUILD_SOURCEBRANCH")),
            _sha(get("BUILD_SOURCEVERSION")),
        )
    if get("BITBUCKET_BUILD_NUMBER") or get("BITBUCKET_COMMIT"):
        return Refs(
            clean_url(get("BITBUCKET_GIT_HTTP_ORIGIN") or get("BITBUCKET_GIT_SSH_ORIGIN")),
            get("BITBUCKET_BRANCH"),
            _sha(get("BITBUCKET_COMMIT")),
        )
    if get("JENKINS_URL") or get("JENKINS_HOME"):
        return Refs(
            clean_url(get("GIT_URL") or get("GIT_URL_1")),
            get("CHANGE_BRANCH") or _branch(get("GIT_BRANCH")) or get("BRANCH_NAME"),
            _sha(get("GIT_COMMIT")),
        )
    if get("CIRCLECI"):
        return Refs(clean_url(get("CIRCLE_REPOSITORY_URL")), get("CIRCLE_BRANCH"), _sha(get("CIRCLE_SHA1")))
    if get("BUILDKITE"):
        return Refs(clean_url(get("BUILDKITE_REPO")), get("BUILDKITE_BRANCH"), _sha(get("BUILDKITE_COMMIT")))
    return Refs()


class Reader:
    """Refs for a folder: git first, CI variables for the gaps. Repository
    discovery is cached; a folder with no repository is looked at again
    after a few seconds (a `git init` or `git clone` during the run)."""

    def __init__(self, path: Optional[str] = None, environ: Optional[Mapping[str, str]] = None):
        self.path = os.path.abspath(path or os.getcwd())
        self._environ = environ
        self._repo: Optional[Repo] = None
        self._missed_at: Optional[float] = None
        self._ci: Optional[Refs] = None

    def _find(self) -> Optional[Repo]:
        if self._repo is not None:
            return self._repo
        now = time.monotonic()
        if self._missed_at is not None and now - self._missed_at < _MISS_TTL:
            return None
        self._repo = discover(self.path)
        if self._repo is None:
            self._missed_at = now
        return self._repo

    def refs(self) -> Refs:
        try:
            if self._ci is None:
                self._ci = ci_refs(self._environ)
            repo = self._find()
            found = repo.refs() if repo else Refs()
            if found.head and not found.branch:
                # Detached checkout: the CI's branch names it, not its commit
                # (a pull request build checks out a merge commit).
                return found.fill(replace(self._ci, head=None))
            return found.fill(self._ci)
        except Exception:
            return Refs()


_readers: Dict[str, Reader] = {}
_readers_lock = threading.Lock()


def reader(path: Optional[str] = None) -> Reader:
    """A shared `Reader` for `path` (default: the current folder)."""
    key = os.path.abspath(path or os.getcwd())
    with _readers_lock:
        found = _readers.get(key)
        if found is None:
            found = _readers[key] = Reader(key)
        return found
