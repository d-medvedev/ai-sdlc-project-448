import fnmatch
import os
import subprocess

from .errors import SdlcError


def _git(worktree, args, check=False):
    proc = subprocess.run(
        ["git", "-C", worktree, *args],
        text=True,
        capture_output=True,
    )
    if check and proc.returncode != 0:
        raise SdlcError(
            "E_GIT_COMMAND",
            proc.stderr.strip() or f"git {' '.join(args)} failed",
            exit_code=2,
        )
    return proc


def head_sha(worktree):
    proc = _git(worktree, ["rev-parse", "HEAD"])
    if proc.returncode != 0:
        raise SdlcError("E_GIT_HEAD", "cannot resolve git HEAD in worktree", exit_code=2)
    return proc.stdout.strip()


def commit_exists(worktree, sha):
    if not isinstance(sha, str) or not sha:
        return False
    proc = _git(worktree, ["cat-file", "-e", f"{sha}^{{commit}}"])
    return proc.returncode == 0


def is_ancestor(worktree, ancestor, descendant):
    if not commit_exists(worktree, ancestor) or not commit_exists(worktree, descendant):
        return False
    proc = _git(worktree, ["merge-base", "--is-ancestor", ancestor, descendant])
    return proc.returncode == 0


def changed_paths(worktree, base, target):
    proc = _git(worktree, ["diff", "--name-only", base, target])
    if proc.returncode != 0:
        raise SdlcError("E_GIT_DIFF", "cannot compute git diff", exit_code=2)
    return [line for line in proc.stdout.splitlines() if line]


def expand_dot_ignore_paths(dot_ignore_paths, run_id=None):
    """Expand the ``<runId>`` placeholder in ``acceptance.dotIgnorePaths``.

    Config is data, so a project may use ``docs/reviews/<runId>/**`` without
    guessing the run id at configuration time.  The placeholder is expanded
    only from the current state's runId; it is never expanded from a report or
    an external claim.
    """
    patterns = []
    for pattern in dot_ignore_paths or []:
        if run_id is not None and "<runId>" in pattern:
            pattern = pattern.replace("<runId>", str(run_id))
        patterns.append(pattern)
    return patterns


def filter_non_product_paths(paths, dot_ignore_paths, run_id=None):
    ignored = [".sdlc/"] + expand_dot_ignore_paths(dot_ignore_paths, run_id)
    result = []
    for path in paths:
        ignored_path = False
        for pattern in ignored:
            if pattern.endswith("/"):
                if path == pattern.rstrip("/") or path.startswith(pattern):
                    ignored_path = True
                    break
            elif fnmatch.fnmatch(path, pattern):
                ignored_path = True
                break
        if not ignored_path:
            result.append(path)
    return result
