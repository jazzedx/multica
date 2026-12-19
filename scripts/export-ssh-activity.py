#!/usr/bin/env python3
"""Publish read-only commit statistics for one administrator-selected Git repository.

Run this on the repository host or an authorized full mirror, with read-only
access to the repository. Pin both arguments in the scheduler or a restricted
SSH command. Ignore SSH_ORIGINAL_COMMAND. Never derive either argument from a
web request. For SSH, pin the server host key and restrict the dedicated key to
this command, without forwarding, shell or PTY access.

Use the repository ID from the workspace repository-activity listing. Every
five minutes, capture stdout in a private temporary file. On success, atomically
rename it to <id>.json (mode 0600) in MULTICA_SSH_ACTIVITY_DIR. Mount that
directory read-only in the API. Delete the file to revoke access immediately.
Reports expire after 15 minutes. The report exposes names and commit titles
to workspace members; it contains no file list, patch or author email field.
"""

import argparse
import datetime
import json
import os
import re
import subprocess
import sys

MAX_COMMITS = 20000
MAX_BYTES = 8 << 20
STAT = re.compile(
    rb"\s*(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?\s*"
)


def timestamp(seconds):
    return datetime.datetime.fromtimestamp(seconds, datetime.timezone.utc).isoformat()


def export(repo, repo_id):
    def git(*args):
        return subprocess.check_output(
            ["git", "--no-pager", "--no-replace-objects", "-C", repo, *args],
            env={"PATH": os.defpath, "LC_ALL": "C", "GIT_TERMINAL_PROMPT": "0",
                 "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
                 "GIT_NO_LAZY_FETCH": "1"},
            stdin=subprocess.DEVNULL, timeout=90,
        )

    git_dir = os.fsdecode(git("rev-parse", "--absolute-git-dir").rstrip(b"\n"))
    if os.path.realpath(git_dir) not in (os.path.realpath(repo), os.path.realpath(os.path.join(repo, ".git"))):
        raise ValueError("expected a repository root")
    if git("rev-parse", "--is-shallow-repository").strip() != b"false":
        raise ValueError("incomplete repository")
    # Resolve HEAD once. A bare repository with a missing default branch is
    # not empty when another branch exists.
    head = git("rev-parse", "--verify", "HEAD^{commit}").strip().decode("ascii")
    raw = git(
        "log", "--no-color", "--no-show-signature", "--no-textconv", "--no-ext-diff",
        "--no-notes", "--encoding=UTF-8", "--shortstat", "--no-diff-merges",
        "--format=%x00%H%x00%P%x00%ct%x00%an%x00%s%x00%(trailers:key=Co-authored-by,valueonly)%x00",
        f"--max-count={MAX_COMMITS + 1}", head, "--",
    )
    fields = raw.split(b"\0")
    if fields[0] or (len(fields) - 1) % 7 or not 1 < len(fields) <= 1 + 7 * MAX_COMMITS:
        raise ValueError("invalid or oversized history")
    rows = []
    for i in range(1, len(fields), 7):
        sha, parents, date, author, title, trailers, stats = fields[i:i+7]
        added = removed = 0
        if stats.strip():
            match = STAT.fullmatch(stats)
            if not match:
                raise ValueError("unknown git shortstat")
            added, removed = int(match[2] or 0), int(match[3] or 0)
        agent = any(line.strip().lower() == b"vertex-agent <dev@vertex-ai>"
                    for line in trailers.splitlines())
        rows.append(dict(
            sha=sha.decode("ascii"), parents=parents.decode("ascii").split(),
            author=author.decode("utf8", "replace"), subject=title.decode("utf8", "replace"),
            committed_at=timestamp(int(date)), additions=added, deletions=removed,
            attribution="unknown_agent" if agent else "unattributed",
        ))
    now = datetime.datetime.now(datetime.timezone.utc).isoformat()
    report = json.dumps(dict(repository_id=repo_id, generated_at=now, commits=rows),
                        ensure_ascii=False, separators=(",", ":")).encode("utf8")
    if len(report) > MAX_BYTES:
        raise ValueError("oversized report")
    sys.stdout.buffer.write(report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repository", required=True, help="absolute local repository directory")
    parser.add_argument("--id", required=True, help="workspace repository ID")
    args = parser.parse_args()
    if not os.path.isabs(args.repository) or not re.fullmatch("[0-9a-f]{32}", args.id):
        parser.error("expected an absolute directory and a 32-character repository ID")
    export(args.repository, args.id)
