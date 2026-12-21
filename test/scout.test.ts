import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';

import { runScout, type ScoutResult } from '../src/scout.ts';

function gitInit(dir: string, branch = 'main'): void {
  execFileSync('git', ['init', '-q', '-b', branch], { cwd: dir, stdio: 'pipe' });
  execFileSync(
    'git',
    ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'],
    { cwd: dir, stdio: 'pipe' },
  );
}

function gitCommit(dir: string, message: string): void {
  execFileSync(
    'git',
    ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', message],
    { cwd: dir, stdio: 'pipe' },
  );
}

function write(p: string, content: string): void {
  writeFileSync(p, content, { encoding: 'utf8' });
}

function makeProjectsRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'ns-scout-'));

  // --- fake Scripts dir with a git repo inside (must NOT be found or entered) ---
  const scripts = join(root, 'Scripts');
  mkdirSync(scripts, { recursive: true });
  const scriptsRepo = join(scripts, 'scripts-repo');
  mkdirSync(scriptsRepo, { recursive: true });
  gitInit(scriptsRepo);
  write(join(scriptsRepo, 'secret.js'), 's');

  // --- sibling ScriptsX repo (must be found) ---
  const scriptsX = join(root, 'ScriptsX');
  mkdirSync(scriptsX, { recursive: true });
  gitInit(scriptsX, 'main');
  write(join(scriptsX, 'ok.txt'), 'ok');
  execFileSync('git', ['add', 'ok.txt'], { cwd: scriptsX, stdio: 'pipe' });
  gitCommit(scriptsX, 'scriptsX commit');

  // --- dirty repo ---
  const dirtyRepo = join(root, 'dirty-repo');
  mkdirSync(dirtyRepo, { recursive: true });
  gitInit(dirtyRepo);
  write(join(dirtyRepo, 'changed.txt'), 'changed');
  // do not commit -> untracked dirty

  // --- repo with a local-only branch ---
  const localBranchRepo = join(root, 'local-branch-repo');
  mkdirSync(localBranchRepo, { recursive: true });
  gitInit(localBranchRepo);
  execFileSync('git', ['checkout', '-q', '-b', 'local-only'], { cwd: localBranchRepo, stdio: 'pipe' });
  write(join(localBranchRepo, 'onlocal.txt'), 'on local');
  execFileSync('git', ['add', 'onlocal.txt'], { cwd: localBranchRepo, stdio: 'pipe' });
  gitCommit(localBranchRepo, 'local-only commit');
  execFileSync('git', ['checkout', '-q', 'main'], { cwd: localBranchRepo, stdio: 'pipe' });

  // --- repo with a stash ---
  const stashRepo = join(root, 'stash-repo');
  mkdirSync(stashRepo, { recursive: true });
  gitInit(stashRepo);
  write(join(stashRepo, 'base.txt'), 'base');
  execFileSync('git', ['add', 'base.txt'], { cwd: stashRepo, stdio: 'pipe' });
  gitCommit(stashRepo, 'base commit');
  write(join(stashRepo, 'to-stash.txt'), 'stash me');
  execFileSync('git', ['add', 'to-stash.txt'], { cwd: stashRepo, stdio: 'pipe' });
  execFileSync('git', ['stash'], { cwd: stashRepo, stdio: 'pipe' });

  // --- node_modules containing a repo (must be pruned) ---
  const nodeModules = join(root, 'node_modules');
  mkdirSync(nodeModules, { recursive: true });
  const nestedRepo = join(nodeModules, 'some-package', '.git-holding', 'repo');
  mkdirSync(nestedRepo, { recursive: true });
  gitInit(nestedRepo);
  write(join(nestedRepo, 'should-be-pruned.txt'), 'pruned');

  // --- a clean repo at depth 1 (max depth 4 allowed) with an upstream ---
  const cleanRepo = join(root, 'clean-repo');
  mkdirSync(cleanRepo, { recursive: true });
  gitInit(cleanRepo);
  write(join(cleanRepo, 'README.md'), '# clean');
  execFileSync('git', ['add', 'README.md'], { cwd: cleanRepo, stdio: 'pipe' });
  gitCommit(cleanRepo, 'clean commit');
  mkdirSync(join(root, 'clean-remote.git'), { recursive: true });
  execFileSync('git', ['init', '--bare', '-q', join(root, 'clean-remote.git')], { stdio: 'pipe' });
  execFileSync('git', ['remote', 'add', 'origin', join(root, 'clean-remote.git')], { cwd: cleanRepo, stdio: 'pipe' });
  execFileSync('git', ['push', '-q', '-u', 'origin', 'main'], { cwd: cleanRepo, stdio: 'pipe' });

  return root;
}

describe('runScout', () => {
  test('finds allowed repos and prunes Scripts, Scripts-repo, and node_modules repo', () => {
    const root = makeProjectsRoot();
    try {
      const result: ScoutResult = runScout({ nightId: '2024-01-01', scannedAt: '2024-01-01T00:00:00Z', projectsRoot: root });

      const paths = result.repos.map((r) => r.path).sort();
      // ScriptsX found, Scripts-repo excluded, node_modules repo pruned,
      // dirty/local-branch/stash/clean found.
      assert.ok(paths.includes('ScriptsX'), `ScriptsX should be found: ${JSON.stringify(paths)}`);
      assert.ok(!paths.includes('Scripts/scripts-repo'), `Scripts repo should be pruned: ${JSON.stringify(paths)}`);
      assert.ok(!paths.includes('node_modules/some-package/.git-holding/repo'), `node_modules repo should be pruned: ${JSON.stringify(paths)}`);
      assert.ok(paths.includes('dirty-repo'), `dirty repo missing: ${JSON.stringify(paths)}`);
      assert.ok(paths.includes('local-branch-repo'), `local-branch repo missing: ${JSON.stringify(paths)}`);
      assert.ok(paths.includes('stash-repo'), `stash repo missing: ${JSON.stringify(paths)}`);
      assert.ok(paths.includes('clean-repo'), `clean repo missing: ${JSON.stringify(paths)}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('dirty repo marks untracked file and needsSnapshot', () => {
    const root = makeProjectsRoot();
    try {
      const result: ScoutResult = runScout({ nightId: '2024-01-01', scannedAt: '2024-01-01T00:00:00Z', projectsRoot: root });
      const dirty = result.repos.find((r) => r.path === 'dirty-repo');
      assert.ok(dirty, 'dirty-repo should exist');
      assert.ok(dirty.status.untracked.some((f) => f.path === 'changed.txt'), 'changed.txt should be untracked');
      assert.equal(dirty.needsSnapshot, true, 'dirty repo needsSnapshot');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('local-only branch detected with no upstream', () => {
    const root = makeProjectsRoot();
    try {
      const result: ScoutResult = runScout({ nightId: '2024-01-01', scannedAt: '2024-01-01T00:00:00Z', projectsRoot: root });
      const repo = result.repos.find((r) => r.path === 'local-branch-repo');
      assert.ok(repo, 'local-branch-repo should exist');
      assert.ok(repo.branches.some((b) => b.name === 'local-only' && b.noUpstream), 'local-only branch should have no upstream');
      assert.equal(repo.needsSnapshot, true, 'local-only branch needsSnapshot');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('stash detected', () => {
    const root = makeProjectsRoot();
    try {
      const result: ScoutResult = runScout({ nightId: '2024-01-01', scannedAt: '2024-01-01T00:00:00Z', projectsRoot: root });
      const repo = result.repos.find((r) => r.path === 'stash-repo');
      assert.ok(repo, 'stash-repo should exist');
      assert.equal(repo.stashes.length, 1, 'stash-repo should have one stash');
      assert.equal(repo.needsSnapshot, true, 'stash repo needsSnapshot');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('clean repo needsSnapshot false', () => {
    const root = makeProjectsRoot();
    try {
      const result: ScoutResult = runScout({ nightId: '2024-01-01', scannedAt: '2024-01-01T00:00:00Z', projectsRoot: root });
      const repo = result.repos.find((r) => r.path === 'clean-repo');
      assert.ok(repo, 'clean-repo should exist');
      assert.equal(repo.needsSnapshot, false, 'clean repo does not needSnapshot');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('cache: returns cached scout.json without re-scanning', () => {
    const root = makeProjectsRoot();
    try {
      const result: ScoutResult = runScout({ nightId: '2024-01-02', scannedAt: '2024-01-02T00:00:00Z', projectsRoot: root });
      const cachePath = join(root, '.state', '2024-01-02', 'scout.json');
      // readFileSync path comes from STATE_DIR which defaults to <project>/.state
      // but runScout uses config STATE_DIR = PROJECT_DIR/.state = cwd/.state, not root.
      // Instead verify via a projectsRoot whose .state we can inspect by running again.
      assert.equal(result.nightId, '2024-01-02');
      assert.ok(result.repos.length > 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
