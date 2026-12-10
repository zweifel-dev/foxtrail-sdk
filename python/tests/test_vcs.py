import os

import pytest
from conftest import commit, git, make_repo

from foxtrail_trail import vcs
from foxtrail_trail.vcs import Reader, Refs, ci_refs, clean_url, discover, remote_url


def test_branch_head_and_remote(repo):
    refs = discover(str(repo)).refs()
    assert refs.branch == "main"
    assert refs.head == git(repo, "rev-parse", "HEAD")
    assert refs.repository_url == "https://github.com/acme/orders.git"


def test_found_from_a_subfolder(repo):
    sub = repo / "src" / "orders"
    sub.mkdir(parents=True)
    assert discover(str(sub)).refs().branch == "main"


def test_no_repository(tmp_path):
    folder = tmp_path / "plain"
    folder.mkdir()
    if discover(str(folder)) is not None:
        pytest.skip("tmp folder is inside a repository")
    assert Reader(str(folder), environ={}).refs() == Refs()


def test_new_commit_and_branch_are_seen(repo):
    r = discover(str(repo))
    first = r.refs()
    head = commit(repo)
    second = r.refs()
    assert second.head == head != first.head
    git(repo, "checkout", "-q", "-b", "feature/orders-export")
    third = r.refs()
    assert third.branch == "feature/orders-export" and third.head == head
    head2 = commit(repo, "other.txt")
    assert r.refs().head == head2


def test_cached_until_files_change(repo, monkeypatch):
    r = discover(str(repo))
    r.refs()
    calls = []
    original = r._read
    monkeypatch.setattr(r, "_read", lambda *a: calls.append(1) or original(*a))
    r.refs()
    r.refs()
    assert calls == []
    commit(repo)
    r.refs()
    assert calls == [1]


def test_packed_refs(repo):
    head = git(repo, "rev-parse", "HEAD")
    git(repo, "pack-refs", "--all")
    assert not (repo / ".git" / "refs" / "heads" / "main").exists()
    refs = discover(str(repo)).refs()
    assert refs.head == head and refs.branch == "main"


def test_packed_refs_written_by_hand(tmp_path):
    gitdir = tmp_path / "w" / ".git"
    gitdir.mkdir(parents=True)
    sha = "a" * 40
    (gitdir / "HEAD").write_text("ref: refs/heads/release/2.0\n")
    (gitdir / "packed-refs").write_text(
        "# pack-refs with: peeled fully-peeled sorted\n"
        f"{'b' * 40} refs/heads/main\n"
        f"{sha} refs/heads/release/2.0\n"
        f"^{'c' * 40}\n"
    )
    (gitdir / "config").write_text('[remote "upstream"]\n\turl = git@gitlab.example.com:acme/orders.git\n')
    refs = discover(str(tmp_path / "w")).refs()
    assert refs == Refs("ssh://gitlab.example.com/acme/orders.git", "release/2.0", sha)


def test_detached_head(repo):
    head = git(repo, "rev-parse", "HEAD")
    git(repo, "checkout", "-q", "--detach")
    refs = discover(str(repo)).refs()
    assert refs.head == head and refs.branch is None


def test_unborn_branch(tmp_path):
    path = tmp_path / "empty"
    path.mkdir()
    git(path, "init", "-q", "-b", "main")
    refs = discover(str(path)).refs()
    assert refs.branch == "main" and refs.head is None


def test_worktree(repo, tmp_path):
    wt = tmp_path / "orders-wt"
    git(repo, "worktree", "add", "-q", "-b", "feature/wt", str(wt))
    assert (wt / ".git").is_file()
    r = discover(str(wt))
    assert r.git_dir != r.common_dir
    refs = r.refs()
    assert refs.branch == "feature/wt"
    assert refs.head == git(repo, "rev-parse", "HEAD")
    assert refs.repository_url == "https://github.com/acme/orders.git"
    head = commit(wt, "wt.txt")
    assert r.refs().head == head
    # the main checkout still reports its own branch
    assert discover(str(repo)).refs().branch == "main"


def test_worktree_with_packed_branch(repo, tmp_path):
    wt = tmp_path / "orders-wt2"
    git(repo, "worktree", "add", "-q", "-b", "feature/packed", str(wt))
    head = git(wt, "rev-parse", "HEAD")
    git(repo, "pack-refs", "--all")
    assert discover(str(wt)).refs() == Refs("https://github.com/acme/orders.git", "feature/packed", head)


def test_git_dir_variable(repo, tmp_path, monkeypatch):
    monkeypatch.setenv("GIT_DIR", str(repo / ".git"))
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    assert discover(str(elsewhere)).refs().branch == "main"


@pytest.mark.parametrize(
    "url, clean",
    [
        ("https://github.com/acme/orders.git", "https://github.com/acme/orders.git"),
        ("https://x-access-token:ghs_secret@github.com/acme/orders.git", "https://github.com/acme/orders.git"),
        ("https://user@dev.azure.com/acme/orders/_git/orders", "https://dev.azure.com/acme/orders/_git/orders"),
        ("https://gitlab-ci-token:glcbt-123@gitlab.example.com/acme/orders.git?x=1#y", "https://gitlab.example.com/acme/orders.git"),
        ("git@github.com:acme/orders.git", "ssh://github.com/acme/orders.git"),
        ("github.com:acme/orders.git", "ssh://github.com/acme/orders.git"),
        ("ssh://git@github.com:22/acme/orders.git", "ssh://github.com:22/acme/orders.git"),
        ("/home/someone/repos/orders", None),
        ("../orders", None),
        ("file:///srv/git/orders.git", None),
        ("C:\\repos\\orders", None),
        ("", None),
        (None, None),
    ],
)
def test_clean_url(url, clean):
    assert clean_url(url) == clean


def test_remote_url_parsing():
    config = """
[core]
\trepositoryformatversion = 0
[remote "upstream"]
\turl = https://github.com/other/orders.git
[remote "origin"]
\tURL = "https://github.com/acme/orders.git"
\tfetch = +refs/heads/*:refs/remotes/origin/*
"""
    assert remote_url(config) == "https://github.com/acme/orders.git"
    assert remote_url('[remote "fork"]\n url = git@example.com:acme/orders.git') == "git@example.com:acme/orders.git"
    assert remote_url("[core]\n bare = false") is None


SHA = "0123456789abcdef0123456789abcdef01234567"


@pytest.mark.parametrize(
    "env, expected",
    [
        (
            {"GITHUB_ACTIONS": "true", "GITHUB_SERVER_URL": "https://github.com", "GITHUB_REPOSITORY": "acme/orders",
             "GITHUB_REF": "refs/heads/main", "GITHUB_REF_NAME": "main", "GITHUB_SHA": SHA},
            Refs("https://github.com/acme/orders", "main", SHA),
        ),
        (
            {"GITHUB_ACTIONS": "true", "GITHUB_REPOSITORY": "acme/orders", "GITHUB_REF": "refs/pull/7/merge",
             "GITHUB_REF_NAME": "7/merge", "GITHUB_HEAD_REF": "feature/export", "GITHUB_SHA": SHA},
            Refs("https://github.com/acme/orders", "feature/export", SHA),
        ),
        (
            {"GITHUB_ACTIONS": "true", "GITHUB_REPOSITORY": "acme/orders", "GITHUB_REF": "refs/tags/v1.0",
             "GITHUB_REF_TYPE": "tag", "GITHUB_REF_NAME": "v1.0", "GITHUB_SHA": SHA},
            Refs("https://github.com/acme/orders", None, SHA),
        ),
        (
            {"GITLAB_CI": "true", "CI_PROJECT_URL": "https://gitlab.example.com/acme/orders",
             "CI_REPOSITORY_URL": "https://gitlab-ci-token:secret@gitlab.example.com/acme/orders.git",
             "CI_COMMIT_BRANCH": "main", "CI_COMMIT_REF_NAME": "main", "CI_COMMIT_SHA": SHA},
            Refs("https://gitlab.example.com/acme/orders", "main", SHA),
        ),
        (
            {"GITLAB_CI": "true", "CI_REPOSITORY_URL": "https://gitlab-ci-token:secret@gitlab.example.com/acme/orders.git",
             "CI_MERGE_REQUEST_SOURCE_BRANCH_NAME": "feature/mr", "CI_COMMIT_REF_NAME": "feature/mr", "CI_COMMIT_SHA": SHA},
            Refs("https://gitlab.example.com/acme/orders.git", "feature/mr", SHA),
        ),
        (
            {"TF_BUILD": "True", "BUILD_REPOSITORY_URI": "https://acme@dev.azure.com/acme/orders/_git/orders",
             "BUILD_SOURCEBRANCH": "refs/heads/main", "BUILD_SOURCEVERSION": SHA},
            Refs("https://dev.azure.com/acme/orders/_git/orders", "main", SHA),
        ),
        (
            {"TF_BUILD": "True", "BUILD_REPOSITORY_URI": "https://dev.azure.com/acme/orders/_git/orders",
             "BUILD_SOURCEBRANCH": "refs/pull/9/merge", "SYSTEM_PULLREQUEST_SOURCEBRANCH": "refs/heads/feature/pr",
             "BUILD_SOURCEVERSION": SHA},
            Refs("https://dev.azure.com/acme/orders/_git/orders", "feature/pr", SHA),
        ),
        (
            {"BITBUCKET_BUILD_NUMBER": "5", "BITBUCKET_GIT_HTTP_ORIGIN": "http://bitbucket.org/acme/orders",
             "BITBUCKET_BRANCH": "main", "BITBUCKET_COMMIT": SHA},
            Refs("http://bitbucket.org/acme/orders", "main", SHA),
        ),
        (
            {"JENKINS_URL": "https://ci.example.com/", "GIT_URL": "https://github.com/acme/orders.git",
             "GIT_BRANCH": "origin/main", "GIT_COMMIT": SHA},
            Refs("https://github.com/acme/orders.git", "main", SHA),
        ),
        (
            {"JENKINS_URL": "https://ci.example.com/", "GIT_URL": "https://github.com/acme/orders.git",
             "CHANGE_BRANCH": "feature/pr", "GIT_BRANCH": "PR-4", "GIT_COMMIT": SHA},
            Refs("https://github.com/acme/orders.git", "feature/pr", SHA),
        ),
        (
            {"CIRCLECI": "true", "CIRCLE_REPOSITORY_URL": "git@github.com:acme/orders.git",
             "CIRCLE_BRANCH": "main", "CIRCLE_SHA1": SHA},
            Refs("ssh://github.com/acme/orders.git", "main", SHA),
        ),
        (
            {"BUILDKITE": "true", "BUILDKITE_REPO": "git@github.com:acme/orders.git",
             "BUILDKITE_BRANCH": "main", "BUILDKITE_COMMIT": "HEAD"},
            Refs("ssh://github.com/acme/orders.git", "main", None),
        ),
        ({}, Refs()),
    ],
)
def test_ci_variables(env, expected):
    assert ci_refs(env) == expected


def test_ci_fills_detached_checkout(repo):
    head = git(repo, "rev-parse", "HEAD")
    git(repo, "checkout", "-q", "--detach")
    git(repo, "remote", "remove", "origin")
    env = {"GITHUB_ACTIONS": "true", "GITHUB_REPOSITORY": "acme/orders", "GITHUB_HEAD_REF": "feature/pr",
           "GITHUB_SHA": SHA}
    refs = Reader(str(repo), environ=env).refs()
    # git's commit wins over the CI's merge commit; the CI names the branch
    assert refs == Refs("https://github.com/acme/orders", "feature/pr", head)


def test_ci_only_without_git(tmp_path):
    folder = tmp_path / "build"
    folder.mkdir()
    env = {"CIRCLECI": "true", "CIRCLE_REPOSITORY_URL": "https://github.com/acme/orders",
           "CIRCLE_BRANCH": "main", "CIRCLE_SHA1": SHA}
    reader = Reader(str(folder), environ=env)
    if discover(str(folder)) is None:
        assert reader.refs() == Refs("https://github.com/acme/orders", "main", SHA)


def test_git_branch_wins_over_ci(repo):
    env = {"CIRCLECI": "true", "CIRCLE_BRANCH": "other", "CIRCLE_SHA1": SHA}
    refs = Reader(str(repo), environ=env).refs()
    assert refs.branch == "main" and refs.head == git(repo, "rev-parse", "HEAD")


def test_reader_never_raises(monkeypatch, repo):
    reader = Reader(str(repo), environ={})
    monkeypatch.setattr(vcs, "discover", lambda *_: (_ for _ in ()).throw(OSError("boom")))
    assert reader.refs() == Refs()


def test_shared_reader_per_folder(repo):
    assert vcs.reader(str(repo)) is vcs.reader(str(repo) + os.sep)
    assert vcs.reader(str(repo)).refs().branch == "main"


def test_repo_made_during_run_is_found_later(tmp_path, monkeypatch):
    folder = tmp_path / "later"
    folder.mkdir()
    reader = Reader(str(folder), environ={})
    if discover(str(folder)) is not None:
        pytest.skip("tmp folder is inside a repository")
    assert reader.refs() == Refs()
    make_repo(folder, remote=None)
    monkeypatch.setattr(vcs, "_MISS_TTL", 0.0)
    assert reader.refs().branch == "main"
