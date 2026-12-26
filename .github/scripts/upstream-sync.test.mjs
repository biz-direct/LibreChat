import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

test('publishing is opt-in and never uses the workflow token', () => {
  assert.match(workflow, /publish:\n(?: {8}.*\n)*? {8}default: false/);
  assert.match(workflow, /allow_prerelease:\n(?: {8}.*\n)*? {8}default: false/);
  assert.match(workflow, /GH_TOKEN: \$\{\{ steps\.app\.outputs\.token \}\}/);
  assert.doesNotMatch(workflow, /github\.token|secrets\.GITHUB_TOKEN|: write\n {4}steps/);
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
