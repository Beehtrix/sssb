#!/usr/bin/env bash
# Which commits does the secret scan read? checks.yml's `secret-scan` job asks this and hands the answer to gitleaks as
# `--log-opts`. Without one, gitleaks walks `git log --all`: every branch on the remote, which a full-history checkout
# fetches. A secret-like string on one branch then failed the scan on every other open pull request, and the pressure
# fell on the wrong people: each author saw a finding in a file their pull request never touched.
#
#   pull_request  <default branch>..<head sha>: every commit the pull request would bring to the default branch,
#                 including one it added a secret in and deleted again (a secret committed then deleted is still
#                 leaked, which is why the checkout is full-depth). Measured from the default branch, not the pull
#                 request's base: a pull request into another branch (one that holds a secret, say) and then retargeted
#                 at the default branch runs no new scan, so its first run must already have read everything the
#                 default branch lacks. Commits on the default branch were read when they landed there.
#                 It also fails unless the default branch is one the workflow's push trigger names (PUSH_BRANCHES,
#                 below): a repository whose default branch was renamed (`trunk`) would otherwise never scan a push
#                 to it, with every pull request's scan still green.
#   push          HEAD: the whole history of the branch that was pushed (one the workflow's push trigger names: in
#                 SSSB's own repository `main`, `integration` or an `int-*` branch), never `--all`, so whatever reaches
#                 the default branch is still scanned in full.
#   anything else fails: a new trigger decides its own range here, in review, rather than silently scanning
#                 everything (the failure this script exists to end) or nothing.
#
# Inputs, all environment: EVENT_NAME (github.event_name), and for a pull request DEFAULT_BRANCH and HEAD_SHA
# (github.event.repository.default_branch and github.event.pull_request.head.sha) and PUSH_BRANCHES, the branches the
# workflow's `on.push.branches` names, space-separated, as written there (the default branch must be one of them by its
# own name: a pattern such as `int-*` is not matched against it); the default branch's tip is read from the clone's
# remote-tracking ref for it. They are passed as environment, never interpolated into the
# script, so a value cannot become shell. Prints the range alone on stdout, one line with no space in it:
# gitleaks splits `--log-opts` on spaces, and warns about a value that carries its own quotes. Diagnostics go to
# stderr; a failure exits non-zero having printed nothing, so a caller that captures the range and runs under `set -e`
# stops. The checkout must hold the head and the default branch (fetch-depth 0, which fetches every branch).
set -euo pipefail

fail() {
    echo "secret-scan-range: $1" >&2
    exit 1
}

# A full object id, SHA-1 or SHA-256, and a commit this clone has: a short or odd value would be read by git as a ref
# name or an option, and a missing commit makes gitleaks fail with an error that does not name the cause.
commit() {
    local name=$1 value=${2:-}
    [[ "$value" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || fail "$name is not a full commit id (${value:-unset})"
    git cat-file -e "${value}^{commit}" 2> /dev/null || fail "$name ($value) is not a commit in this clone: check out with fetch-depth 0"
}

# The default branch's tip, by its name: a plain branch name (no option, no range, no `..`), whose remote-tracking ref
# the clone holds.
default_tip() {
    local name=${DEFAULT_BRANCH:-}
    [[ "$name" =~ ^[A-Za-z0-9._][A-Za-z0-9._/-]*$ && "$name" != *..* ]] || fail "DEFAULT_BRANCH is not a branch name (${name:-unset})"
    git rev-parse --verify --quiet "refs/remotes/origin/${name}^{commit}" ||
        fail "DEFAULT_BRANCH ($name) has no refs/remotes/origin/$name in this clone: check out with fetch-depth 0"
}

# The default branch is one whose pushes run the scan: named, as it is, in PUSH_BRANCHES.
pushed() {
    local branch branches
    # read into an array, never an unquoted expansion: that would glob `int-*` against the checkout's files
    read -r -a branches <<< "${PUSH_BRANCHES:-}"
    [[ ${#branches[@]} -gt 0 ]] || fail "PUSH_BRANCHES is unset: set it to the branches the workflow's on.push.branches names"
    for branch in "${branches[@]}"; do
        [[ "$branch" == "$DEFAULT_BRANCH" ]] && return 0
    done
    fail "the default branch ($DEFAULT_BRANCH) is not one whose pushes run this scan (PUSH_BRANCHES: $PUSH_BRANCHES): name it in the workflow's on.push.branches and in PUSH_BRANCHES, one line of names separated by spaces"
}

case "${EVENT_NAME:-}" in
pull_request)
    commit HEAD_SHA "${HEAD_SHA:-}"
    tip=$(default_tip)
    pushed
    echo "${tip}..${HEAD_SHA}"
    ;;
push)
    echo HEAD
    ;;
*)
    fail "no range for the event '${EVENT_NAME:-unset}': add one here before the workflow runs on it"
    ;;
esac
