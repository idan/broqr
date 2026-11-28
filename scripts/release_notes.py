#!/usr/bin/env python3
"""Minimal release notes from exact Git commits, including earlier draft builds."""

import argparse
import json
import os
import re
import subprocess
import sys


FULL_SHA = re.compile(r"[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?\Z")


def git(*args, optional=False):
    result = subprocess.run(
        ["git", "-c", "log.showSignature=false", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if result.returncode:
        if optional:
            return None
        raise RuntimeError(result.stderr.strip() or "Git command failed")
    return result.stdout.strip()


def resolve_commit(ref):
    return git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}", optional=True)


def release_commit(release):
    # Published tags are authoritative: target_commitish can be a moving branch.
    tag = release.get("tag_name", "")
    if tag:
        commit = resolve_commit("refs/tags/" + tag)
        if commit:
            return commit
    # Drafts often have no Git tag yet. Our workflow records their exact SHA.
    target = release.get("target_commitish", "")
    if FULL_SHA.fullmatch(target):
        return resolve_commit(target)
    return None


def escape_subject(subject):
    return "".join("\\" + char if char in "\\`*_{}[]<>" else char for char in subject)


def generate_notes(commit, current_tag, releases, repository, server_url="https://github.com"):
    head = resolve_commit(commit)
    if not head:
        raise ValueError("The build commit is not available in the checkout")
    released_commits = {
        resolved
        for release in releases
        if release.get("tag_name") != current_tag
        if (resolved := release_commit(release))
    }
    # Choose the newest released ancestor of this build, not a later release
    # that happened to finish first. Exclude our own draft on workflow reruns.
    history = git("rev-list", "--topo-order", head).splitlines()
    previous = next((sha for sha in history if sha in released_commits), None)
    revision_range = f"{previous}..{head}" if previous else head
    commits = git("log", "--reverse", "--format=%H%x00%s", revision_range)
    base_url = f"{server_url.rstrip('/')}/{repository}/commit"
    lines = [f"Build: [`{head[:7]}`]({base_url}/{head})", ""]
    if commits:
        for entry in commits.splitlines():
            sha, subject = entry.split("\x00", 1)
            lines.append(f"- [`{sha[:7]}`]({base_url}/{sha}) {escape_subject(subject)}")
    else:
        lines.append("No new commits.")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--repository", default=os.environ.get("GITHUB_REPOSITORY"), required=False)
    parser.add_argument("--server-url", default=os.environ.get("GITHUB_SERVER_URL", "https://github.com"))
    args = parser.parse_args()
    if not args.repository:
        parser.error("--repository or GITHUB_REPOSITORY is required")
    # gh api --paginate | jq --slurp produces an array of release-list pages.
    pages = json.load(sys.stdin)
    releases = [release for page in pages for release in page]
    sys.stdout.write(generate_notes(args.commit, args.tag, releases, args.repository, args.server_url))


if __name__ == "__main__":
    main()
