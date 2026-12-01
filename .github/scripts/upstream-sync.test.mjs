import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = readFileSync(new URL('./upstream-sync.sh', import.meta.url), 'utf8');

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
    spawnSync('bash', ['-c', script, '--', 'fork', 'upstream'], { cwd, encoding: 'utf8' });
  return { cwd, git, commit, initial, sync };
}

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
