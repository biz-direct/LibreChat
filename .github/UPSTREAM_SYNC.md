# Review-only upstream sync

`upstream-sync.yml` is manual, fork-specific, and independent of deployment. It proposes one
official `LibreChat-AI/LibreChat` release tag for `dev`; it never pushes to `dev`, force-pushes,
merges a PR, or deploys the application. No scheduled trigger is enabled.

## Which release

`tag` accepts `v<major>.<minor>.<patch>` and, only with `allow_prerelease`, `-rc<n>`. The tag must
exist upstream and be part of upstream `main`. The tag name decides what a pre-release is: upstream
marks its final releases as pre-releases on GitHub too, so that flag says nothing here.

## Maintainer prerequisites

- The workflow must be on the fork's default branch (`main`) before it can be dispatched. Changes
  land in `dev` first and reach `main` through a separate reviewed PR, never through this workflow.
- Dry runs need no setup. Publishing needs a GitHub App, because `GITHUB_TOKEN` cannot push commits
  that change workflow files and pull requests it opens do not start CI:
  1. Create a GitHub App owned by the organization, with no webhook and these repository
     permissions: **Contents**, **Pull requests** and **Workflows**, all read and write.
  2. Install it on this repository only.
  3. Add its App ID as the Actions variable `UPSTREAM_SYNC_APP_ID` and a private key as the Actions
     secret `UPSTREAM_SYNC_APP_PRIVATE_KEY`.

  Without them a publishing run stops at its first step and says so. The repository setting that
  lets Actions create pull requests applies to `GITHUB_TOKEN` and can stay off.

- Check deploy integrations. Candidate branches must not deploy to production.

## Run

1. Dispatch **Review upstream sync** from the default branch with the tag and `publish` off. Read
   the summary and check the release SHA.
2. Dispatch again with `publish` on to propose it. The publish job fetches both sides again and
   fails if `dev` or the tag moved since planning.
3. Review the candidate PR, including workflows, dependencies, configuration and migrations. Run
   required CI and a non-production smoke deployment, then get a separate production approval.
4. Merge with a merge commit. A squash or rebase drops the upstream ancestry the next sync needs.

Conflicts and unrelated histories stop without remote changes. Resolve a conflict by hand: branch
from `dev`, run `git merge --no-ff <tag>`, prefer upstream's version unless the fork's change is
still needed, and open a PR. An existing candidate branch is never overwritten; inspect it instead.
If PR creation fails after the branch was pushed, open the PR from that branch by hand.

The trusted workflow revision's scripts are loaded before merging; upstream application code,
install scripts and Git hooks are not executed. The App token is minted after the merge is prepared,
is limited to this repository, and is the only write credential.

## Local verification

```sh
node --test .github/scripts/upstream-sync.test.mjs
shellcheck .github/scripts/upstream-*.sh
actionlint .github/workflows/upstream-sync.yml
```

Tests use disposable real Git repositories and cover current/ahead, behind, diverged, conflicting,
dirty, and unrelated histories, and final, candidate, missing and off-`main` tags. They neither
access GitHub nor change remote refs.
