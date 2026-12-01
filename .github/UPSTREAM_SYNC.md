# Review-only upstream sync

`upstream-sync.yml` is intentionally manual, fork-specific, and independent of deployment.
It proposes official `LibreChat-AI/LibreChat:main` changes; it never pushes to the target,
force-pushes, merges a PR, or deploys the application. No scheduled trigger is enabled.

## Maintainer prerequisites

- The workflow must be reviewed into `dev`, then promoted by a separate reviewed PR to the
  fork's default branch (`main`) before dispatch. GitHub requires manually dispatched workflows
  to exist on the default branch; merging only the implementation PR into `dev` does not activate it.
- The sync target is fixed to `dev`, created from the fork's existing `main` with maintainer
  approval. Official `main` is the release source; official `dev` is not used. Promote tested
  fork changes from `dev` to `main` through a separate reviewed PR, never through this workflow.
  The workflow does not create a target branch or change repository settings.
- To publish, GitHub must allow Actions to create pull requests. Initial API inspection returned
  `can_approve_pull_request_reviews: false` (the combined create/approve setting).
  A maintainer must decide whether to enable it; the workflow does not change that setting.
  Dry runs need only read access. Publication uses the job-scoped `GITHUB_TOKEN`, not a PAT.
- Check existing Vercel Git integrations and other deploy automation. Candidate branches must not
  auto-deploy to production. This workflow does not call deploy hooks or attach deployment secrets.

## Run

1. Dispatch **Review upstream sync** from the default branch and leave `publish` false. Read the summary and inspect the exact upstream SHA.
2. Dispatch again with `publish` true only when ready to propose changes. Each run simulates
   real Git merges. The publish job re-fetches both heads and fails if either changed since planning.
3. Review the candidate PR: fork customizations are preserved by a merge commit. Divergence is
   merged only into a candidate; conflicts and unrelated histories stop without remote changes.
   Existing candidates are never overwritten; inspect the existing branch/PR instead of retrying
   with a force push. If PR creation fails after a successful branch push, open a PR from that
   candidate manually after resolving the permissions/policy issue.
4. Review all incoming workflows, dependencies, config and migrations. Run required CI and a
   non-production smoke deployment, then obtain a separate production approval. Nothing auto-merges.

GitHub suppresses most follow-up Actions events created by `GITHUB_TOKEN`; a bot-created PR may
not automatically run normal PR CI. Do not treat absent checks as success. Use an approved manual
CI path or have a maintainer establish an appropriately scoped GitHub App before relying on
bot-triggered PR checks. The workflow only tests merge behavior, not the upstream application.

The trusted workflow revision's script is loaded before merging; upstream application code,
install scripts and Git hooks are not executed. Only publication receives write permissions.

## Local verification

```sh
node --test .github/scripts/upstream-sync.test.mjs
shellcheck .github/scripts/upstream-sync.sh
actionlint .github/workflows/upstream-sync.yml
```

Tests use disposable real Git repositories and cover current/ahead, behind, diverged, conflicting,
dirty, and unrelated histories. They neither access GitHub nor change remote refs.
