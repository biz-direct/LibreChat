import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = readFileSync(new URL('./upstream-sync.sh', import.meta.url), 'utf8');
const release = readFileSync(new URL('./upstream-release.sh', import.meta.url), 'utf8');
const workflow = readFileSync(new URL('../workflows/upstream-sync.yml', import.meta.url), 'utf8');

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'upstream-sync-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', 'fork');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  function commit(file, content) {
    writeFileSync(join(cwd, file), content);
    git('add', file);
    git('commit', '-m', file);
    return git('rev-parse', 'HEAD');
  }
  const initial = commit('shared', 'initial\n');
  git('branch', 'upstream');
  const sync = () =>
    spawnSync('bash', ['-c', script, '--', 'fork', 'upstream', 'v1.2.0'], {
      cwd,
      encoding: 'utf8',
    });
  return { cwd, git, commit, initial, sync };
}

/** An upstream with a final release, a candidate after it, and a tag that never reached main. */
function releases(t) {
  const fork = repository(t);
  const official = repository(t);
  official.git('branch', '-m', 'upstream', 'main');
  official.git('checkout', 'main');
  const final = official.commit('final', '1\n');
  official.git('tag', '-a', 'v1.2.0', '-m', 'annotated');
  const candidate = official.commit('candidate', '1\n');
  official.git('tag', 'v1.3.0-rc1');
  official.git('checkout', '-b', 'side');
  official.commit('side', '1\n');
  official.git('tag', 'v9.9.9');
  const fetch = (tag, allow = 'false') =>
    spawnSync('bash', ['-c', release, '--', tag, allow, official.cwd], {
      cwd: fork.cwd,
      encoding: 'utf8',
    });
  const fetched = () => fork.git('rev-parse', 'refs/sync/upstream^{commit}');
  return { final, candidate, fetch, fetched };
}

test('a final release is fetched at its commit, not at the head of main', (t) => {
  const { final, fetch, fetched } = releases(t);
  const result = fetch('v1.2.0');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fetched(), final);
});

test('a release candidate needs an explicit opt-in', (t) => {
  const { candidate, fetch, fetched } = releases(t);
  const refused = fetch('v1.3.0-rc1');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /release candidate.*allow_prerelease/);
  assert.equal(fetch('v1.3.0-rc1', 'true').status, 0);
  assert.equal(fetched(), candidate);
});

test('anything but a release tag is refused before fetching', (t) => {
  const { fetch } = releases(t);
  for (const tag of ['main', 'chart-2.0.3', 'v1.2', 'v1.2.0-beta', 'v1.2.0:refs/heads/x']) {
    const result = fetch(tag, 'true');
    assert.notEqual(result.status, 0, tag);
    assert.match(result.stderr, /not an upstream release tag/);
  }
});

test('a missing tag and a tag outside main are refused', (t) => {
  const { fetch } = releases(t);
  assert.match(fetch('v5.0.0').stderr, /Check that the tag exists/);
  assert.match(fetch('v9.9.9').stderr, /not on upstream main/);
});

/** One job of the workflow, and the script of one of its steps, exactly as GitHub would run it. */
const job = (name) => workflow.match(new RegExp(`\n  ${name}:\n((?: {4}.*\n|\n)+)`))[1];
const steps = (name) =>
  job(name)
    .split(/\n {6}- /)
    .slice(1);
function shell(name, title) {
  const step = steps(name).find((text) => text.startsWith(`name: ${title}`));
  const [, script] = step.match(/\n {8}run: \|\n([\s\S]*)/);
  return script.replace(/^ {10}/gm, '');
}

/** A fork checkout with the real scripts, its GitHub remote, an upstream release and a stub `gh`. */
function publication(t) {
  const fork = repository(t);
  const official = repository(t);
  mkdirSync(join(fork.cwd, '.github/scripts'), { recursive: true });
  fork.commit('.github/scripts/upstream-sync.sh', script);
  fork.commit('.github/scripts/upstream-release.sh', release);
  fork.git('branch', 'dev');
  official.git('branch', '-m', 'upstream', 'main');
  official.git('fetch', fork.cwd, 'dev');
  official.git('checkout', '-B', 'main', 'FETCH_HEAD');
  official.commit('official', '1\n');
  official.git('tag', 'v1.2.0');

  const temp = mkdtempSync(join(tmpdir(), 'upstream-publish-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const remote = join(temp, 'remote.git');
  fork.git('clone', '--bare', '.', remote);
  fork.git('remote', 'add', 'origin', remote);
  writeFileSync(
    join(temp, 'gh'),
    `#!/usr/bin/env bash
echo "$*" >> "$TEMP_DIR/gh.log"
case "$*" in
  *deployment-branch-policies*) [[ -n "$POLICY" ]] && echo "$POLICY" ;;
  *environments/upstream-sync*) echo "\${CUSTOM:-true}" ;;
esac
`,
  );
  chmodSync(join(temp, 'gh'), 0o755);
  const log = (file) => {
    try {
      return readFileSync(join(temp, file), 'utf8');
    } catch {
      return '';
    }
  };
  const run = (name, title, env = {}) =>
    spawnSync('bash', ['-e', '-c', shell(name, title)], {
      cwd: fork.cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${temp}:${process.env.PATH}`,
        TEMP_DIR: temp,
        GITHUB_SHA: fork.git('rev-parse', 'HEAD'),
        GITHUB_OUTPUT: join(temp, 'output'),
        GITHUB_STEP_SUMMARY: join(temp, 'summary'),
        TAG: 'v1.2.0',
        ALLOW_PRERELEASE: 'false',
        FORK_URL: fork.cwd,
        UPSTREAM_URL: official.cwd,
        ...env,
      },
    });
  const base = fork.git('rev-parse', 'dev');
  const upstream = official.git('rev-parse', 'v1.2.0');
  return { fork, official, remote, log, run, base, upstream };
}

test('publishing is opt-in and only the App can write', () => {
  assert.match(workflow, /publish:\n(?: {8}.*\n)*? {8}default: false/);
  assert.match(workflow, /allow_prerelease:\n(?: {8}.*\n)*? {8}default: false/);
  assert.match(workflow, /\npermissions:\n {2}contents: read\n\n/);
  assert.match(job('preflight'), /\n {4}permissions:\n {6}actions: read\n {4}steps:/);
  assert.equal(workflow.match(/\bpermissions:/g).length, 2);
  assert.doesNotMatch(workflow, /write-all|secrets\.GITHUB_TOKEN|secrets: inherit/);
  assert.deepEqual(
    workflow.match(/.*: write$/gm).map((line) => line.trim()),
    [
      'permission-contents: write',
      'permission-pull-requests: write',
      'permission-workflows: write',
    ],
  );
  assert.match(job('publish'), /GH_TOKEN: \$\{\{ steps\.app\.outputs\.token \}\}/);
  assert.equal(workflow.match(/github\.token/g).length, 1);
  assert.match(job('preflight'), /github\.token/);
});

test('only main-only environment jobs see the App key', () => {
  for (const name of ['preflight', 'publish']) {
    assert.match(job(name), /\n {4}environment: upstream-sync\n/);
    assert.match(job(name), /secrets\.UPSTREAM_SYNC_APP_PRIVATE_KEY/);
  }
  assert.equal(workflow.match(/\bsecrets\b/g).length, 2);
  assert.doesNotMatch(job('plan'), /environment:/);
  assert.doesNotMatch(job('preflight'), /uses:/);
  for (const name of ['preflight', 'plan']) {
    assert.match(job(name), /github\.ref == 'refs\/heads\/main'/);
  }
  assert.match(job('plan'), /^ {4}needs: preflight\n/);
  assert.match(job('plan'), /needs\.preflight\.result == 'success' \|\| !inputs\.publish/);
  assert.match(job('publish'), /^ {4}needs: plan\n {4}if: inputs\.publish && /);
});

test('the token is minted after the merge, by a pinned action, and never persisted', () => {
  const titles = steps('publish').map((step) => step.split('\n')[0]);
  assert.equal(titles.length, 4);
  assert.match(titles[0], /^uses: actions\/checkout@/);
  assert.match(titles[1], /^name: Revalidate plan/);
  assert.match(titles[2], /^name: Mint/);
  assert.match(titles[3], /^name: Publish/);
  const uses = workflow.match(/uses: .*/g);
  for (const line of uses) {
    assert.match(line, /@[0-9a-f]{40} # v\d+$/);
  }
  const checkouts = uses.filter((line) => line.includes('actions/checkout@')).length;
  assert.equal(workflow.match(/persist-credentials: false/g).length, checkouts);
  assert.equal(workflow.match(/persist-credentials/g).length, checkouts);
});

test('no expression is expanded inside a shell script', () => {
  for (const name of ['preflight', 'plan', 'publish']) {
    for (const step of steps(name)) {
      const [, script = ''] = step.split(/\n {8}run: /);
      assert.doesNotMatch(script, /\$\{\{/);
    }
  }
});

test('preflight needs a main-only environment, the App ID and the key', (t) => {
  const { run } = publication(t);
  const title = 'Require the GitHub App';
  const ready = { POLICY: 'branch:main', APP_ID: '1', HAS_KEY: 'true' };
  const result = run('preflight', title, ready);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const [change, message] of [
    [{ CUSTOM: 'false' }, /to the main branch/],
    [{ POLICY: '' }, /Could not read the branch policy/],
    [{ POLICY: 'branch:main,branch:*' }, /Only the main branch/],
    [{ POLICY: 'tag:main' }, /Only the main branch/],
    [{ APP_ID: '' }, /UPSTREAM_SYNC_APP_ID/],
    [{ HAS_KEY: 'false' }, /UPSTREAM_SYNC_APP_PRIVATE_KEY/],
  ]) {
    const refused = run('preflight', title, { ...ready, ...change });
    assert.notEqual(refused.status, 0, JSON.stringify(change));
    assert.match(refused.stdout, message);
  }
});

test('publishing stops with a reason when either side moved', (t) => {
  const { run, log, base, upstream } = publication(t);
  const title = 'Revalidate plan';
  const moved = run('publish', title, { BASE: upstream, UPSTREAM: upstream });
  assert.notEqual(moved.status, 0);
  assert.match(moved.stdout, /dev moved since planning/);
  const retagged = run('publish', title, { BASE: base, UPSTREAM: base });
  assert.notEqual(retagged.status, 0);
  assert.match(retagged.stdout, /v1\.2\.0 moved upstream/);
  assert.equal(log('output'), '');
  const result = run('publish', title, { BASE: base, UPSTREAM: upstream });
  assert.equal(result.status, 0, result.stderr);
  assert.match(log('output'), /status=ready/);
});

test('a sync script that cannot be loaded stops both jobs', (t) => {
  const { run, log, base, upstream } = publication(t);
  const env = { BASE: base, UPSTREAM: upstream, GITHUB_SHA: '0'.repeat(40) };
  assert.notEqual(run('publish', 'Revalidate plan', env).status, 0);
  assert.notEqual(run('plan', 'Prepare merge', env).status, 0);
  assert.equal(log('output'), '');
});

test('publishing pushes a new branch, never overwrites one, and stops on a failed lookup', (t) => {
  const { fork, remote, run, log, base, upstream } = publication(t);
  const title = 'Publish review branch';
  const env = { BASE: base, UPSTREAM: upstream, BRANCH: 'automation/candidate' };
  assert.equal(run('publish', 'Revalidate plan', env).status, 0);
  const heads = () => fork.git('ls-remote', '--heads', remote);

  const before = heads();
  fork.git('remote', 'set-url', 'origin', `${remote}-missing`);
  const unreachable = run('publish', title, env);
  assert.notEqual(unreachable.status, 0);
  // One failure, from the lookup: the push was never tried.
  assert.equal(unreachable.stderr.match(/^fatal: .*missing/gm).length, 1, unreachable.stderr);
  assert.doesNotMatch(log('gh.log'), /pr create/);
  fork.git('remote', 'set-url', 'origin', remote);
  assert.equal(heads(), before);

  const result = run('publish', title, env);
  assert.equal(result.status, 0, result.stderr);
  assert.match(log('gh.log'), /pr create --base dev --head automation\/candidate/);
  const published = heads();
  assert.match(published, /refs\/heads\/automation\/candidate/);

  fork.commit('later', '1\n');
  const refused = run('publish', title, env);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stdout, /already exists/);
  assert.equal(heads(), published);
  assert.match(shell('publish', title), /push origin "HEAD:refs\/heads\/\$BRANCH"\n/);
  assert.equal(shell('publish', title).match(/\bpush\b/g).length, 1);
});

test('already current or fork ahead is a no-op', (t) => {
  const { git, commit, sync } = repository(t);
  assert.equal(sync().stdout.trim(), 'status=current');
  const head = commit('custom', 'keep\n');
  assert.equal(sync().stdout.trim(), 'status=current');
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('behind target produces a review merge without changing target', (t) => {
  const { git, commit, initial, sync } = repository(t);
  git('checkout', 'upstream');
  const upstream = commit('official', 'new\n');
  const result = sync();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /status=ready/);
  assert.match(
    result.stdout,
    new RegExp(`branch=automation/upstream-v1.2.0-${initial.slice(0, 12)}`),
  );
  assert.equal(git('log', '-1', '--format=%s'), 'chore: merge upstream LibreChat v1.2.0');
  assert.equal(git('rev-parse', 'fork'), initial);
  assert.equal(git('rev-parse', 'HEAD^1'), initial);
  assert.equal(git('rev-parse', 'HEAD^2'), upstream);
});

test('divergence preserves both histories and custom files', (t) => {
  const { cwd, git, commit, sync } = repository(t);
  const fork = commit('custom', 'preserve\n');
  git('checkout', 'upstream');
  const upstream = commit('official', 'new\n');
  const result = sync();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git('rev-parse', 'fork'), fork);
  assert.equal(git('rev-parse', 'HEAD^1'), fork);
  assert.equal(git('rev-parse', 'HEAD^2'), upstream);
  assert.equal(readFileSync(join(cwd, 'custom'), 'utf8'), 'preserve\n');
});

test('conflicts fail and abort cleanly without moving either ref', (t) => {
  const { git, commit, sync } = repository(t);
  const fork = commit('shared', 'fork\n');
  git('checkout', 'upstream');
  const upstream = commit('shared', 'official\n');
  const result = sync();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Merge conflict/);
  assert.equal(git('rev-parse', 'fork'), fork);
  assert.equal(git('rev-parse', 'upstream'), upstream);
  assert.equal(git('status', '--porcelain'), '');
});

test('dirty worktrees are refused', (t) => {
  const { cwd, sync } = repository(t);
  writeFileSync(join(cwd, 'untracked'), 'keep');
  const result = sync();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /dirty worktree/);
});

test('unrelated histories require manual intervention', (t) => {
  const { git, commit, sync } = repository(t);
  git('checkout', '--orphan', 'unrelated');
  git('rm', '-rf', '.');
  const head = commit('different', 'unrelated\n');
  git('branch', '-f', 'upstream', head);
  const result = sync();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unrelated histories/);
});
