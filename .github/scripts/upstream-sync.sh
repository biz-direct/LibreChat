#!/usr/bin/env bash
# Prepare a candidate without changing the target ref or executing upstream code.
set -euo pipefail

base="$(git rev-parse --verify "${1:?base ref}^{commit}")"
upstream="$(git rev-parse --verify "${2:?upstream ref}^{commit}")"
tag="${3:?release tag}"
if [[ -n "$(git status --porcelain)" ]]; then
  echo 'Refusing to sync a dirty worktree.' >&2
  exit 1
fi
if git merge-base --is-ancestor "$upstream" "$base"; then
  echo 'status=current'
  exit 0
fi
if ! git merge-base "$base" "$upstream" >/dev/null; then
  echo 'Unrelated histories; maintainer intervention required.' >&2
  exit 1
fi

git checkout --detach "$base" >&2
# Never reset, rebase, force push, or run files from the upstream revision.
if ! git -c core.hooksPath=/dev/null -c user.name='github-actions[bot]' \
  -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  merge --no-ff -m "chore: merge upstream LibreChat $tag" "$upstream" >&2; then
  git -c core.hooksPath=/dev/null merge --abort
  echo 'Merge conflict; no remote refs changed. Resolve upstream changes manually.' >&2
  exit 1
fi
printf 'status=ready\nbase=%s\nupstream=%s\nbranch=automation/upstream-%s-%s\n' \
  "$base" "$upstream" "$tag" "${base:0:12}"
