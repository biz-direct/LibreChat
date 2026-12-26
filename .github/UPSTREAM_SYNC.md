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
  3. Create the environment `upstream-sync` (Settings → Environments). Under **Deployment branches
     and tags** choose **Selected branches and tags** and add one branch rule: `main`. Do this before
     the first publishing run, because GitHub creates a missing environment without restrictions.
  4. In that environment add the variable `UPSTREAM_SYNC_APP_ID` and a private key as the secret
     `UPSTREAM_SYNC_APP_PRIVATE_KEY`. Do **not** add the key as a repository secret: a workflow on any
     branch, including a candidate branch, could read it and push to every branch.
  5. Protect `main`. Whoever can push there can change this workflow, so the environment is only as
     safe as that branch.

  The `preflight` job checks the branch rule, the variable and the secret, and stops a publishing run
  before it plans anything. It cannot tell a repository secret from an environment secret. Required
  reviewers on the environment are optional; they are asked twice, for `preflight` and `publish`. The repository setting that
  lets Actions create pull requests applies to `GITHUB_TOKEN` and can stay off.

- Check deploy integrations. Candidate branches must not deploy to production.

## Run

1. Dispatch **Review upstream sync** from the default branch with the tag and `publish` off. Read
   the summary and check the release SHA.
2. **Before publishing**, read what the release changes in `.github/`:
   `git diff <last synced tag> <tag> -- .github`. See "What publishing exposes".
3. Dispatch again with `publish` on to propose it. The publish job fetches both sides again and
   fails if `dev` or the tag moved since planning.
4. CI starts as soon as the PR opens. Review the PR, including workflows, dependencies,
   configuration and migrations. Do a non-production smoke deployment, then get a separate
   production approval.
5. Merge with a merge commit. A squash or rebase drops the upstream ancestry the next sync needs.

Conflicts and unrelated histories stop without remote changes. Resolve a conflict by hand: branch
from `dev`, run `git merge --no-ff <tag>`, prefer upstream's version unless the fork's change is
still needed, and open a PR. An existing candidate branch is never overwritten; inspect it instead.
If PR creation fails after the branch was pushed, open the PR from that branch by hand.

The trusted workflow revision's scripts are loaded before merging; upstream application code,
install scripts and Git hooks are not executed. The App token is minted after the merge is prepared,
is limited to this repository, and is the only write credential.

## What publishing exposes

The App's push and PR start CI at once, **before anyone has reviewed the candidate**. The branch is
in this repository, so `push` and `pull_request` workflows run as the release wrote them, together
with its install scripts and tests. They get every repository and organization secret and variable
shared with this repository, and whatever `GITHUB_TOKEN` permissions they ask for, which can include
writing to the repository. The `upstream-sync` environment keeps the App key out of their reach. Keep
other credentials in restricted environments too, and never point CI at a self-hosted runner that can
reach private systems.

## Local verification

```sh
node --test .github/scripts/upstream-sync.test.mjs
shellcheck .github/scripts/upstream-*.sh
actionlint .github/workflows/upstream-sync.yml
```

Tests use disposable real Git repositories and cover current/ahead, behind, diverged, conflicting,
dirty, and unrelated histories, and final, candidate, missing and off-`main` tags. They also run the
workflow's own shell steps against local repositories and a stub `gh`, and check its credentials,
permissions and step order. They neither access GitHub nor change remote refs.
`upstream-sync-tests.yml` runs them on pull requests that touch these files.
