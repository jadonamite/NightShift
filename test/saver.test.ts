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
} from 'node:fs';
import { execFileSync } from 'node:child_process';

import { runSaver } from '../src/saver.ts';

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
});
