#!/usr/bin/env bash
# Fetch one upstream release tag into refs/sync/upstream. Reads refs only; runs no upstream code.
set -euo pipefail

tag="${1:?release tag}"
allow_prerelease="${2:?true or false}"
remote="${3:?upstream repository}"

if [[ ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-rc[0-9]+)?$ ]]; then
  echo "::error::'$tag' is not an upstream release tag. Use v<major>.<minor>.<patch> or v<major>.<minor>.<patch>-rc<n>." >&2
  exit 1
fi
# The tag name decides: upstream flags its final releases as pre-releases on GitHub too.
if [[ "$tag" == *-rc* && "$allow_prerelease" != true ]]; then
  echo "::error::$tag is a release candidate. Dispatch again with allow_prerelease to sync it." >&2
  exit 1
fi
if ! git fetch --no-tags "$remote" \
  "+refs/tags/$tag:refs/sync/upstream" '+refs/heads/main:refs/sync/upstream-main' >&2; then
  echo "::error::Could not fetch $tag and main from upstream. Check that the tag exists." >&2
  exit 1
fi
if ! git merge-base --is-ancestor 'refs/sync/upstream^{commit}' refs/sync/upstream-main; then
  echo "::error::$tag is not on upstream main; maintainer review required." >&2
  exit 1
fi
