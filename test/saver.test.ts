import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  readFileSync,
  statSync,
  mkdirSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';

import { runSaver, filterPatchSecrets } from '../src/saver.ts';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function makeBareRemote(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ns-saver-remote-'));
  execFileSync('git', ['init', '--bare', dir], { stdio: 'pipe' });
  return dir;
}

function makeState(): string {
  return mkdtempSync(join(tmpdir(), 'ns-saver-state-'));
}

function makeFixtureRepo(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `ns-saver-${name}-`));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], {
    cwd: dir,
    stdio: 'pipe',
  });
  return dir;
}

function indexMtime(dir: string): number {
  return statSync(join(dir, '.git', 'index')).mtimeMs;
}

/** Read-only git status on a scanned repo: never refreshes the index. */
function readOnlyStatus(cwd: string): string {
  return execFileSync(
    'git',
    ['-c', 'core.fsmonitor=false', 'status', '--porcelain=v1'],
    { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
  );
}

type RepoStateLike = import('../src/saver.ts').RepoStateLike;

function write(p: string, content: string): void {
  writeFileSync(p, content, { encoding: 'utf8' });
}

/** Build a scout RepoStateLike whose `path` is relative to `projectsRoot`. */
function makeScoutRepo(
  repoAbs: string,
  projectsRoot: string,
  overrides: Partial<{
    branch: string | null;
    modified: Array<{ path: string; mtime: string | null }>;
    deleted: Array<{ path: string; mtime: string | null }>;
    untracked: Array<{ path: string; mtime: string | null }>;
    branches: Array<{
      name: string;
      noUpstream: boolean;
      ahead: number;
      behind: number;
      lastCommitDate: string | null;
    }>;
    stashes: Array<{ ref: string; date: string | null; subject: string }>;
    remotes: Array<{ name: string; url: string }>;
  }> = {},
): RepoStateLike {
  const relPath = repoAbs === projectsRoot ? '.' : repoAbs.slice(projectsRoot.length).replace(/^\//, '');
  return {
    path: relPath,
    branch: overrides.branch ?? 'main',
    status: {
      modified: overrides.modified ?? [],
      deleted: overrides.deleted ?? [],
      untracked: overrides.untracked ?? [],
    },
    branches: overrides.branches ?? [],
    stashes: overrides.stashes ?? [],
    remotes: overrides.remotes ?? [],
    needsSnapshot: true,
  };
}

function saverCfg(backupRemote: string, nightId: string, dryRun: boolean, projectsRoot: string) {
  return {
    backupRemote,
    stateDir: makeState(),
    nightId,
    dryRun,
    projectsRoot,
  };
}

describe('runSaver', () => {
  test('full fixture: .env never in snapshot, repo untouched, snapshot branch exists, main untouched', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('fixture');
    const projectsRoot = dirname(repo);
    const nightId = '2024-01-01';

    write(join(repo, 'modified.txt'), 'v1\n');
    git(repo, ['add', 'modified.txt']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'v1'], {
      cwd: repo,
      stdio: 'pipe',
    });
    write(join(repo, 'modified.txt'), 'v2\n'); // modified on disk

    write(join(repo, 'untracked.txt'), 'new\n');

    write(join(repo, '.env'), 'AKIAIOSFODNN7EXAMPLE=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY\n');

    git(repo, ['checkout', '-q', '-b', 'feature-local']);
    write(join(repo, 'branch-file.txt'), 'branch\n');
    git(repo, ['add', 'branch-file.txt']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'branch commit'], {
      cwd: repo,
      stdio: 'pipe',
    });
    git(repo, ['checkout', '-q', 'main']);

    write(join(repo, 'stashed.txt'), 'stash me\n');
    git(repo, ['add', 'stashed.txt']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'stash', 'push', '-q', '-m', 'stashed change'], {
      cwd: repo,
      stdio: 'pipe',
    });

    const beforeStatus = readOnlyStatus(repo);
    const beforeIndex = indexMtime(repo);

    const scout = {
      repos: [
        makeScoutRepo(repo, projectsRoot, {
          branch: 'main',
          modified: [{ path: 'modified.txt', mtime: null }],
          untracked: [
            { path: 'untracked.txt', mtime: null },
            { path: '.env', mtime: null },
          ],
          branches: [{ name: 'feature-local', noUpstream: true, ahead: 1, behind: 0, lastCommitDate: null }],
          stashes: [{ ref: 'stash@{0}', date: null, subject: 'stashed change' }],
        }),
      ],
    };

    const result = runSaver(saverCfg(remote, nightId, false, projectsRoot), scout);

    assert.strictEqual(result.committed, true);
    assert.strictEqual(result.pushed, true);
    assert.strictEqual(result.reposSaved, 1);

    const branches = git(remote, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']);
    assert.ok(branches.split('\n').includes('snapshot/2024-01-01'), `expected snapshot branch, got:\n${branches}`);

    const refs = git(remote, ['for-each-ref', '--format=%(refname:short)']);
    assert.ok(!refs.split('\n').includes('main'), 'main must not exist on backup remote');

    const snapshotTree = git(remote, ['ls-tree', '-r', '--name-only', 'refs/heads/snapshot/2024-01-01']);
    const lines = snapshotTree.split('\n');
    assert.ok(lines.some((l) => l.endsWith('files/modified.txt')), `expected files/modified.txt in snapshot, got:\n${snapshotTree}`);
    assert.ok(lines.some((l) => l.endsWith('files/untracked.txt')), `expected files/untracked.txt in snapshot, got:\n${snapshotTree}`);
    assert.ok(!lines.some((l) => l.endsWith('.env')), '.env must never appear in snapshot');

    const stagingRoot = join(dirname(result.outputPath), 'saver-staging');
    const manifestPath = join(stagingRoot, basename(repo), 'MANIFEST.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.ok(
      manifest.skipped.some((s: { path: string; reason: string }) => s.path === '.env' && s.reason === 'secret'),
      `expected .env skipped as secret, got: ${JSON.stringify(manifest.skipped)}`,
    );

    // Read the after-index mtime BEFORE the after-status call so status cannot
    // rewrite the index first (racy-git).
    const afterIndex = indexMtime(repo);
    const afterStatus = readOnlyStatus(repo);
    assert.strictEqual(afterStatus, beforeStatus);
    assert.strictEqual(afterIndex, beforeIndex);
  });

  test('DRY_RUN stages and scans but never commits or pushes', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('dry');
    const projectsRoot = dirname(repo);
    write(join(repo, 'f.txt'), 'f\n');
    git(repo, ['add', 'f.txt']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'f'], {
      cwd: repo,
      stdio: 'pipe',
    });
    write(join(repo, 'f.txt'), 'f2\n');

    const scout = { repos: [makeScoutRepo(repo, projectsRoot, { modified: [{ path: 'f.txt', mtime: null }] })] };

    const result = runSaver(saverCfg(remote, '2024-01-05', true, projectsRoot), scout);

    assert.strictEqual(result.dryRun, true);
    assert.strictEqual(result.committed, false);
    assert.strictEqual(result.pushed, false);

    const refs = git(remote, ['for-each-ref']);
    assert.strictEqual(refs.trim(), '');
  });

  test('idempotent: re-running same night commits only if something changed', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('idem');
    const projectsRoot = dirname(repo);
    write(join(repo, 'f.txt'), 'f\n');
    git(repo, ['add', 'f.txt']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'f'], {
      cwd: repo,
      stdio: 'pipe',
    });
    write(join(repo, 'f.txt'), 'f2\n');

    const scout = { repos: [makeScoutRepo(repo, projectsRoot, { modified: [{ path: 'f.txt', mtime: null }] })] };

    const cfg = saverCfg(remote, '2024-01-06', false, projectsRoot);
    const first = runSaver(cfg, scout);
    const second = runSaver(cfg, scout);

    assert.strictEqual(first.committed, true);
    assert.strictEqual(second.committed, false);
    assert.strictEqual(second.reposSaved, 1);
  });

  test('refuses BACKUP_REMOTE equal to a scanned repo remote', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('conflict');
    const projectsRoot = dirname(repo);
    write(join(repo, 'f.txt'), 'f\n');
    git(repo, ['add', 'f.txt']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'f'], {
      cwd: repo,
      stdio: 'pipe',
    });

    const scout = {
      repos: [makeScoutRepo(repo, projectsRoot, { remotes: [{ name: 'origin', url: remote }] })],
    };

    assert.throws(() => {
      runSaver(saverCfg(remote, '2024-01-07', false, projectsRoot), scout);
    }, /Refusing: BACKUP_REMOTE/);
  });

  test('fixture repo status and index mtime unchanged after Saver runs (read-only scanned repo)', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('readonly');
    const projectsRoot = dirname(repo);
    write(join(repo, 'a.txt'), 'a\n');
    git(repo, ['add', 'a.txt']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init'], {
      cwd: repo,
      stdio: 'pipe',
    });
    write(join(repo, 'a.txt'), 'a2\n');

    const beforeStatus = readOnlyStatus(repo);
    const beforeIndex = indexMtime(repo);

    const scout = { repos: [makeScoutRepo(repo, projectsRoot, { modified: [{ path: 'a.txt', mtime: null }] })] };

    runSaver(saverCfg(remote, '2024-01-03', false, projectsRoot), scout);

    // Read the after-index mtime BEFORE the after-status call.
    const afterIndex = indexMtime(repo);
    const afterStatus = readOnlyStatus(repo);
    assert.strictEqual(afterStatus, beforeStatus);
    assert.strictEqual(afterIndex, beforeIndex);
  });

  test('secret in non-.env content is removed from the snapshot and recorded', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('secret');
    const projectsRoot = dirname(repo);
    const nightId = '2024-02-01';

    // A local-only branch with a committed config.js containing the literal key value
    // (built conceptually as 'AKIA' + 'QYLPMN5HHHFPZAM2'; gitleaks scans file content).
    git(repo, ['checkout', '-q', '-b', 'secret-branch']);
    write(join(repo, 'config.js'), 'AKIA' + 'QYLPMN5HHHFPZAM2\n');
    git(repo, ['add', 'config.js']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'add config'], {
      cwd: repo,
      stdio: 'pipe',
    });
    git(repo, ['checkout', '-q', 'main']);

    // Untracked notes.txt with the same literal key.
    write(join(repo, 'notes.txt'), 'AKIA' + 'QYLPMN5HHHFPZAM2');

    const scout = {
      repos: [
        makeScoutRepo(repo, projectsRoot, {
          branch: 'main',
          untracked: [{ path: 'notes.txt', mtime: null }],
          branches: [{ name: 'secret-branch', noUpstream: true, ahead: 1, behind: 0, lastCommitDate: null }],
        }),
      ],
    };

    const result = runSaver(saverCfg(remote, nightId, false, projectsRoot), scout);

    assert.ok(result.secretsRemoved >= 2, `expected >= 2 secrets removed, got ${result.secretsRemoved}`);
    assert.strictEqual(result.committed, true);
    assert.strictEqual(result.pushed, true);

    // The snapshot branch must not contain notes.txt nor the branch patch file.
    const snapshotTree = git(remote, ['ls-tree', '-r', '--name-only', `refs/heads/snapshot/${nightId}`]);
    const lines = snapshotTree.split('\n');
    assert.ok(!lines.some((l) => l.endsWith('notes.txt')), 'notes.txt must not appear in snapshot');
    assert.ok(
      !lines.some((l) => l.endsWith('branch-secret-branch.patch')),
      'branch patch must not appear in snapshot',
    );

    // grep on the snapshot ref finds nothing (exit 1).
    // git grep on the snapshot ref finds nothing (exit code 1).
    // git grep on the snapshot ref finds nothing (exit code 1).
    assert.throws(() => {
      execFileSync(
        'git',
        ['-C', remote, 'grep', '-I', 'QYLPMN5HHHFPZAM2', `refs/heads/snapshot/${nightId}`],
        { encoding: 'utf8' },
      );
    });

    // MANIFEST lists secretsRemoved with aws-access-token ruleId and staging-relative paths,
    // and never contains the key text.
    const stagingRoot = join(dirname(result.outputPath), 'saver-staging');
    const manifestPath = join(stagingRoot, basename(repo), 'MANIFEST.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const manifestText = JSON.stringify(manifest);
    assert.ok(!manifestText.includes('QYLPMN5HHHFPZAM2'), 'manifest must never contain the key text');
    assert.ok(
      manifest.secretsRemoved.some((s: { ruleId: string; path: string }) => s.ruleId === 'aws-access-token'),
      `expected aws-access-token entries, got: ${manifestText}`,
    );
    assert.ok(
      manifest.secretsRemoved.every(
        (s: { path: string }) =>
          s.path.startsWith(`${basename(repo)}/files/`) || s.path.startsWith(`${basename(repo)}/patches/`),
      ),
      `expected staging-relative paths, got: ${manifestText}`,
    );
  });

  test('gitleaks missing throws and nothing is pushed', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('nogitleaks');
    const projectsRoot = dirname(repo);
    write(join(repo, 'f.txt'), 'f\n');
    git(repo, ['add', 'f.txt']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'f'], {
      cwd: repo,
      stdio: 'pipe',
    });
    write(join(repo, 'f.txt'), 'f2\n');

    const scout = { repos: [makeScoutRepo(repo, projectsRoot, { modified: [{ path: 'f.txt', mtime: null }] })] };

    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const noGitleaks = mkdtempSync(join(tmpdir(), 'ns-no-gitleaks-'));
    execFileSync('ln', ['-s', realGit, join(noGitleaks, 'git')], { stdio: 'pipe' });

    const originalPath = process.env.PATH;
    process.env.PATH = noGitleaks;
    try {
      assert.throws(() => {
        runSaver(saverCfg(remote, '2024-01-08', false, projectsRoot), scout);
      }, /gitleaks/);
    } finally {
      process.env.PATH = originalPath;
      rmSync(noGitleaks, { recursive: true, force: true });
    }

    // Bare remote has no refs: nothing committed or pushed.
    const refs = git(remote, ['for-each-ref']);
    assert.strictEqual(refs.trim(), '');
  });

  test('filterPatchSecrets on a two-file patch keeps the other file and drops .env', () => {
    const patch = `diff --git a/.env b/.env
index 123..456 100644
--- a/.env
+++ b/.env
@@ -1,2 +1,2 @@
-SECRET=old
+SECRET=new
diff --git a/normal.txt b/normal.txt
index 789..abc 100644
--- a/normal.txt
+++ b/normal.txt
@@ -1 +1 @@
-old
+new
`;
    const { patch: filtered, removed } = filterPatchSecrets(patch);
    assert.ok(!filtered.includes('.env'), '.env section should be removed');
    assert.ok(filtered.includes('normal.txt'), 'normal.txt section should be kept');
    assert.ok(removed.includes('.env'), '.env should be in removed list');
    assert.ok(!removed.includes('normal.txt'), 'normal.txt should not be in removed list');
  });

  test('filterPatchSecrets on format-patch with two commits drops only the .env section', () => {
    const patch = `From abcdef1234567890abcdef1234567890abcdef12 Mon Sep 17 00:00:00 2001
From: Test <test@test>
Date: Mon, 1 Jan 2024 00:00:00 +0000
Subject: [PATCH 1/2] Add .env

diff --git a/.env b/.env
new file mode 100644
index 0000000..1234567
--- /dev/null
+++ b/.env
@@ -0,0 +1 @@
+SECRET=value
From fedcba0987654321fedcba0987654321fedcba09 Mon Sep 17 00:00:00 2001
From: Test <test@test>
Date: Mon, 1 Jan 2024 00:00:00 +0000
Subject: [PATCH 2/2] Add normal file

diff --git a/normal.txt b/normal.txt
new file mode 100644
index 0000000..1234567
--- /dev/null
+++ b/normal.txt
@@ -0,0 +1 @@
+normal content
`;
    const { patch: filtered, removed } = filterPatchSecrets(patch);
    assert.ok(!filtered.includes('SECRET=value'), '.env content should be removed');
    assert.ok(!filtered.includes('diff --git a/.env'), '.env section should be removed');
    assert.ok(filtered.includes('[PATCH 1/2]') && filtered.includes('[PATCH 2/2]'), 'commit headers stay');
    assert.ok(filtered.includes('normal.txt'), 'normal.txt commit should be kept');
    assert.ok(removed.includes('.env'), '.env should be in removed list');
  });

  test('filterPatchSecrets removes a .env in the middle of one commit, also in a folder with spaces', () => {
    const section = (path: string, line: string) =>
      `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${line}\n`;
    const head = `From ${'a'.repeat(40)} Mon Sep 17 00:00:00 2001\nSubject: [PATCH] Three files\n\n`;
    const a = section('a.txt', 'keep-a');
    const b = section('b.txt', 'keep-b');
    const tail = '-- \n2.43.0\n';
    for (const secret of ['.env', 'my dir/.env']) {
      const { patch, removed } = filterPatchSecrets(head + a + section(secret, 'TOKEN=hidden') + b + tail);
      assert.equal(patch, head + a + b + tail);
      assert.ok(removed.includes(secret), `${secret} should be recorded: ${removed.join(',')}`);
    }
  });

  test('push retry: a snapshot branch missing on the remote is pushed again without a new commit', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('retry');
    const nightId = '2024-03-09';
    const projectsRoot = dirname(repo);
    const stateDir = mkdtempSync(join(tmpdir(), 'ns-retry-'));
    try {
      mkdirSync(join(repo, 'new folder'));
      write(join(repo, 'new folder/one.txt'), 'one');
      const status = { modified: [], deleted: [], untracked: [{ path: 'new folder/one.txt', mtime: null }, { path: 'nested/', mtime: null }] };
      const scout = { repos: [{ path: basename(repo), branch: 'main', status, branches: [], stashes: [], remotes: [], needsSnapshot: true }] };
      const cfg = { backupRemote: remote, stateDir, nightId, dryRun: false, projectsRoot };
      const first = runSaver(cfg, scout);
      assert.equal(first.pushed, true);
      assert.equal(first.branch, `snapshot/${nightId}`);
      assert.equal(first.repos[0].files, 1);
      assert.ok(first.repos[0].skipped.some((x) => x.reason === 'nested-repo'));
      git(remote, ['update-ref', '-d', `refs/heads/snapshot/${nightId}`]);
      const second = runSaver(cfg, scout);
      assert.equal(second.committed, false);
      assert.equal(second.pushed, true);
      assert.ok(git(remote, ['rev-parse', `refs/heads/snapshot/${nightId}`]));
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test('stash of tracked .env change plus another file produces patch without .env content', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('stash-secret');
    const projectsRoot = dirname(repo);
    const nightId = '2024-03-01';

    // Add a tracked file and commit it
    write(join(repo, 'tracked.txt'), 'v1\n');
    git(repo, ['add', 'tracked.txt']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'tracked v1'], {
      cwd: repo,
      stdio: 'pipe',
    });

    // Add .env and commit it
    write(join(repo, '.env'), 'SECRET=initial\n');
    git(repo, ['add', '.env']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'add env'], {
      cwd: repo,
      stdio: 'pipe',
    });

    // Modify both files and stash
    write(join(repo, 'tracked.txt'), 'v2\n');
    write(join(repo, '.env'), 'SECRET=modified\n');
    git(repo, ['add', 'tracked.txt', '.env']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'stash', 'push', '-q', '-m', 'stashed changes'], {
      cwd: repo,
      stdio: 'pipe',
    });

    const stashRef = git(repo, ['stash', 'list', '--format=%gd']).trim();

    const scout = {
      repos: [
        makeScoutRepo(repo, projectsRoot, {
          branch: 'main',
          stashes: [{ ref: stashRef, date: null, subject: 'stashed changes' }],
        }),
      ],
    };

    const result = runSaver(saverCfg(remote, nightId, false, projectsRoot), scout);

    assert.strictEqual(result.committed, true);
    assert.strictEqual(result.pushed, true);

    // Verify the stash patch doesn't contain .env content
    const snapshotTree = git(remote, ['ls-tree', '-r', '--name-only', `refs/heads/snapshot/${nightId}`]);
    const lines = snapshotTree.split('\n');
    const stashPatch = lines.find((l) => l.includes('stash-') && l.endsWith('.patch'));
    assert.ok(stashPatch, 'stash patch should exist in snapshot');

    // Read the patch and verify .env is not in it
    const patchContent = git(remote, ['show', `refs/heads/snapshot/${nightId}:${stashPatch}`]);
    assert.ok(!patchContent.includes('.env'), 'stash patch should not contain .env');
    assert.ok(!patchContent.includes('SECRET'), 'stash patch should not contain SECRET');
    assert.ok(patchContent.includes('tracked.txt'), 'stash patch should contain tracked.txt');
  });

  test('tracked modified file with mnemonic seed phrase ends up neither in snapshot nor in working.diff', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('seed-phrase');
    const projectsRoot = dirname(repo);
    const nightId = '2024-04-01';

    // Create settings directory and Mainnet.toml with seed phrase
    mkdirSync(join(repo, 'settings'), { recursive: true });
    write(join(repo, 'settings', 'Mainnet.toml'), 'mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"\n');
    git(repo, ['add', 'settings/Mainnet.toml']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'add settings'], {
      cwd: repo,
      stdio: 'pipe',
    });

    // Modify the file
    write(join(repo, 'settings', 'Mainnet.toml'), 'mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"\nnetwork = "mainnet"\n');
    // Don't commit - just modify

    const scout = {
      repos: [
        makeScoutRepo(repo, projectsRoot, {
          branch: 'main',
          modified: [{ path: 'settings/Mainnet.toml', mtime: null }],
        }),
      ],
    };

    const result = runSaver(saverCfg(remote, nightId, false, projectsRoot), scout);

    assert.strictEqual(result.committed, true);
    assert.strictEqual(result.pushed, true);

    // Verify the file is not in the snapshot
    const snapshotTree = git(remote, ['ls-tree', '-r', '--name-only', `refs/heads/snapshot/${nightId}`]);
    const lines = snapshotTree.split('\n');
    assert.ok(!lines.some((l) => l.includes('Mainnet.toml')), 'Mainnet.toml must not appear in snapshot');

    // Verify secretsRemoved contains nightshift-seed-phrase
    const stagingRoot = join(dirname(result.outputPath), 'saver-staging');
    const manifestPath = join(stagingRoot, basename(repo), 'MANIFEST.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.ok(
      manifest.secretsRemoved.some((s: { ruleId: string }) => s.ruleId === 'nightshift-seed-phrase'),
      `expected nightshift-seed-phrase in secretsRemoved, got: ${JSON.stringify(manifest.secretsRemoved)}`,
    );
  });

  test('push retry: run once, delete backup-work, change a file, run again: pushed is true and the branch has 2 commits', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('push-retry');
    const projectsRoot = dirname(repo);
    const nightId = '2024-05-01';

    write(join(repo, 'file.txt'), 'content\n');
    git(repo, ['add', 'file.txt']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'initial'], {
      cwd: repo,
      stdio: 'pipe',
    });

    const scout = {
      repos: [
        makeScoutRepo(repo, projectsRoot, {
          branch: 'main',
          modified: [{ path: 'file.txt', mtime: null }],
        }),
      ],
    };

    // First run
    const result1 = runSaver(saverCfg(remote, nightId, false, projectsRoot), scout);
    assert.strictEqual(result1.committed, true);
    assert.strictEqual(result1.pushed, true);

    // Delete backup-work (the work clone)
    const stateDir = result1.outputPath.split('/saver.json')[0];
    const workClone = join(stateDir, '..', 'backup-work');
    rmSync(workClone, { recursive: true, force: true });

    // Change a file in the repo
    write(join(repo, 'file.txt'), 'modified content\n');

    // Second run - should recreate work clone and push
    const result2 = runSaver(saverCfg(remote, nightId, false, projectsRoot), scout);
    assert.strictEqual(result2.committed, true);
    assert.strictEqual(result2.pushed, true);

    // Verify branch is back
    const refsAfterRetry = git(remote, ['for-each-ref', '--format=%(refname:short)']);
    assert.ok(refsAfterRetry.includes(`snapshot/${nightId}`), 'branch should be recreated');

    // Verify it has 2 commits
    const log = git(remote, ['log', '--oneline', `refs/heads/snapshot/${nightId}`]);
    const commits = log.trim().split('\n').filter((l) => l.length > 0);
    assert.strictEqual(commits.length, 2, `expected 2 commits, got ${commits.length}: ${log}`);
  });

  test('add -f with forced-tracked ignored file that was modified is saved', () => {
    const remote = makeBareRemote();
    const repo = makeFixtureRepo('add-force');
    const projectsRoot = dirname(repo);
    const nightId = '2024-06-01';

    // Create a .gitignore that ignores *.log
    write(join(repo, '.gitignore'), '*.log\n');
    git(repo, ['add', '.gitignore']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'add gitignore'], {
      cwd: repo,
      stdio: 'pipe',
    });

    // Create a tracked log file (force added despite gitignore)
    write(join(repo, 'debug.log'), 'log content\n');
    git(repo, ['add', '-f', 'debug.log']);
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'add forced log'], {
      cwd: repo,
      stdio: 'pipe',
    });

    // Modify the ignored but tracked file
    write(join(repo, 'debug.log'), 'modified log content\n');

    const scout = {
      repos: [
        makeScoutRepo(repo, projectsRoot, {
          branch: 'main',
          modified: [{ path: 'debug.log', mtime: null }],
        }),
      ],
    };

    const result = runSaver(saverCfg(remote, nightId, false, projectsRoot), scout);

    assert.strictEqual(result.committed, true);
    assert.strictEqual(result.pushed, true);

    // Verify the file is in the snapshot (add -f should have included it)
    const snapshotTree = git(remote, ['ls-tree', '-r', '--name-only', `refs/heads/snapshot/${nightId}`]);
    const lines = snapshotTree.split('\n');
    assert.ok(lines.some((l) => l.endsWith('files/debug.log')), 'debug.log should be in snapshot despite .gitignore');
  });
});
