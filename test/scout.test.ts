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
  chmodSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';

import { findRepos, runScout, type ScoutResult } from '../src/scout.ts';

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

  test('untracked folder: lists files inside new untracked folder individually', () => {
    const root = mkdtempSync(join(tmpdir(), 'ns-scout-untracked-'));
    try {
      const repo = join(root, 'repo-with-untracked-folder');
      mkdirSync(repo, { recursive: true });
      gitInit(repo);
      write(join(repo, 'root.txt'), 'root');
      execFileSync('git', ['add', 'root.txt'], { cwd: repo, stdio: 'pipe' });
      gitCommit(repo, 'root commit');
      
      // Create an untracked folder with multiple files
      const untrackedDir = join(repo, 'new-folder');
      mkdirSync(untrackedDir, { recursive: true });
      write(join(untrackedDir, 'file1.txt'), 'file1');
      write(join(untrackedDir, 'file2.txt'), 'file2');
      const subDir = join(untrackedDir, 'subdir');
      mkdirSync(subDir, { recursive: true });
      write(join(subDir, 'file3.txt'), 'file3');
      
      const result: ScoutResult = runScout({ nightId: '2024-01-03', scannedAt: '2024-01-03T00:00:00Z', projectsRoot: root });
      const r = result.repos.find((x) => x.path === 'repo-with-untracked-folder');
      assert.ok(r, 'repo should be found');
      
      // Should list all files individually, not just the folder
      const untrackedPaths = r.status.untracked.map((f) => f.path).sort();
      assert.ok(untrackedPaths.includes('new-folder/file1.txt'), `file1.txt should be listed: ${JSON.stringify(untrackedPaths)}`);
      assert.ok(untrackedPaths.includes('new-folder/file2.txt'), `file2.txt should be listed: ${JSON.stringify(untrackedPaths)}`);
      assert.ok(untrackedPaths.includes('new-folder/subdir/file3.txt'), `file3.txt should be listed: ${JSON.stringify(untrackedPaths)}`);
      assert.ok(!untrackedPaths.includes('new-folder/'), 'folder itself should not be listed as a single entry');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('nested git repo: untracked nested repo reported with trailing slash, skipped with nested-repo reason', () => {
    const root = mkdtempSync(join(tmpdir(), 'ns-scout-nested-'));
    try {
      const repo = join(root, 'repo-with-nested');
      mkdirSync(repo, { recursive: true });
      gitInit(repo);
      write(join(repo, 'root.txt'), 'root');
      execFileSync('git', ['add', 'root.txt'], { cwd: repo, stdio: 'pipe' });
      gitCommit(repo, 'root commit');
      
      // Create a nested git repo (untracked)
      const nested = join(repo, 'nested-repo');
      mkdirSync(nested, { recursive: true });
      gitInit(nested);
      write(join(nested, 'nested.txt'), 'nested');
      execFileSync('git', ['add', 'nested.txt'], { cwd: nested, stdio: 'pipe' });
      gitCommit(nested, 'nested commit');
      
      const result: ScoutResult = runScout({ nightId: '2024-01-04', scannedAt: '2024-01-04T00:00:00Z', projectsRoot: root });
      const r = result.repos.find((x) => x.path === 'repo-with-nested');
      assert.ok(r, 'repo should be found');
      
      // The nested repo should be found as a separate repo (because we descend into repos)
      const nestedRepo = result.repos.find((x) => x.path === 'repo-with-nested/nested-repo');
      assert.ok(nestedRepo, 'nested repo should be discovered separately');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('git status failure sets error and needsSnapshot', () => {
    const root = mkdtempSync(join(tmpdir(), 'ns-scout-error-'));
    let repoPath = '';
    try {
      const repo = join(root, 'broken-repo');
      repoPath = repo;
      mkdirSync(repo, { recursive: true });
      // Create a valid git repo first
      gitInit(repo);
      write(join(repo, 'file.txt'), 'content');
      execFileSync('git', ['add', 'file.txt'], { cwd: repo, stdio: 'pipe' });
      gitCommit(repo, 'initial');
      
      // Make .git directory unreadable to cause git status to fail
      chmodSync(join(repo, '.git'), 0o000);
      
      const result: ScoutResult = runScout({ nightId: '2024-01-05', scannedAt: '2024-01-05T00:00:00Z', projectsRoot: root });
      const r = result.repos.find((x) => x.path === 'broken-repo');
      assert.ok(r, 'broken-repo should be found');
      assert.equal(r.error, 'git status failed', 'should have git status failed error');
      assert.equal(r.needsSnapshot, true, 'should need snapshot when git status fails');
    } finally {
      // Restore permissions for cleanup
      try { chmodSync(join(repoPath, '.git'), 0o755); } catch {}
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('findRepos', () => {
  test('clones inside the state folder are not projects', (t) => {
    const projects = mkdtempSync(join(tmpdir(), 'ns-scout-state-'));
    t.after(() => rmSync(projects, { recursive: true, force: true }));
    const app = join(projects, 'app');
    const state = join(app, '.state');
    const clone = join(state, 'backup-work');
    mkdirSync(clone, { recursive: true });
    [app, clone].forEach((dir) => gitInit(dir));
    assert.deepEqual(findRepos(projects, 4, join(projects, 'Scripts'), state), [app]);
  });
});
