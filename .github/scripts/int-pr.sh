#!/usr/bin/env bash
# Is this run a pull request into an integration branch? checks.yml runs it in the jobs with an integration fast path
# (adoption-probe and pack-and-consume): true lets such a job skip its expensive steps. The job still RUNS and reports a
# conclusion, under its own name, so no required check goes missing (docs/decisions/2026-12-19-int-pr-fast-path.md).
#
# AN INTEGRATION BRANCH is `integration`, or `int-` followed by anything but a `/`: the branches the "integration and
# int-*" ruleset covers (a ruleset's `*` does not match `/`), and the ones checks.yml's `push` trigger names. A slice
# merged into one of them is proved after the merge, by the full run of that push; the pull request from the branch into
# `main` runs everything before anything reaches `main`.
#
# The answer is false, and every job does its whole work, unless the event is `pull_request` and its base is an
# integration branch. A push (to `main`, `integration` or an `int-*` branch) always runs everything.
#
# Inputs, all environment: EVENT_NAME (github.event_name) and BASE_REF (github.base_ref), passed as environment, never
# interpolated into the script, so a value cannot become shell. Writes `int-pr=true|false` to $GITHUB_OUTPUT when it is
# set, prints the answer and why either way, and exits 0.
set -euo pipefail

answer() {
    echo "int-pr=$1"
    echo "$2"
    if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "int-pr=$1" >> "$GITHUB_OUTPUT"; fi
    exit 0
}

[ "${EVENT_NAME:-}" = pull_request ] || answer false "not a pull request (${EVENT_NAME:-unset}): everything runs"

base=${BASE_REF:-}
case "$base" in
integration | int-*)
    case "$base" in
    */*) ;;
    *) answer true "the pull request's base is $base, an integration branch: the jobs with an integration fast path skip their heavy steps, and the push of the merge runs them" ;;
    esac
    ;;
esac

answer false "the pull request's base is ${base:-unset}, not an integration branch: everything runs"
