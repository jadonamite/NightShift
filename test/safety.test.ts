import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  realpathSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';

import {
  isSecretPath,
  isScriptsPath,
  stripCredentials,
  parsePorcelainV1Z,
  gitRun,
  type PorcelainEntry,
} from '../src/safety.ts';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ns-safety-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], {
    cwd: dir,
    stdio: 'pipe',
  });
  return dir;
}

function write(p: string, content: string): void {
  writeFileSync(p, content, { encoding: 'utf8' });
}

// ---------------------------------------------------------------------------
// isSecretPath
// ---------------------------------------------------------------------------

describe('isSecretPath', () => {
  test('flags .env* except example/sample/template', () => {
    assert.equal(isSecretPath('/home/u/.env'), true);
    assert.equal(isSecretPath('/home/u/.env.local'), true);
    assert.equal(isSecretPath('/home/u/.env.production'), true);
    assert.equal(isSecretPath('/home/u/.env.example'), false);
    assert.equal(isSecretPath('/home/u/.env.sample'), false);
    assert.equal(isSecretPath('/home/u/.env.template'), false);
  });

  test('flags key material, mnemonics, sqlite/db', () => {
    assert.equal(isSecretPath('/home/u/id_rsa'), true);
    assert.equal(isSecretPath('/home/u/id_rsa.bak'), true);
    assert.equal(isSecretPath('/home/u/id_ed25519'), true);
    assert.equal(isSecretPath('/home/u/server.mnemonic'), true);
    assert.equal(isSecretPath('/home/u/cert.pem'), true);
    assert.equal(isSecretPath('/home/u/key.key'), true);
    assert.equal(isSecretPath('/home/u/store.p12'), true);
    assert.equal(isSecretPath('/home/u/store.keystore'), true);
    assert.equal(isSecretPath('/home/u/data.sqlite3'), true);
    assert.equal(isSecretPath('/home/u/data.db'), true);
  });

  test('leaves ordinary files alone', () => {
    assert.equal(isSecretPath('/home/u/notes.txt'), false);
    assert.equal(isSecretPath('/home/u/README.md'), false);
    assert.equal(isSecretPath('/home/u/package.json'), false);
  });
});

// ---------------------------------------------------------------------------
// isScriptsPath (ScriptsX not excluded)
// ---------------------------------------------------------------------------

describe('isScriptsPath', () => {
  test('excludes Scripts but not sibling ScriptsX (realpath based)', () => {
    const root = mkdtempSync(join(tmpdir(), 'ns-guard-'));
    try {
      const scripts = join(root, 'Scripts');
      const scriptsX = join(root, 'ScriptsX');
      mkdirSync(scripts, { recursive: true });
      mkdirSync(scriptsX, { recursive: true });
      write(join(scripts, 'secret.js'), 'x');
      write(join(scriptsX, 'notsecret.js'), 'x');

      assert.equal(isScriptsPath(join(scripts, 'secret.js'), scripts), true);
      assert.equal(isScriptsPath(scripts, scripts), true);
      assert.equal(isScriptsPath(join(scriptsX, 'notsecret.js'), scripts), false);
      assert.equal(isScriptsPath(scriptsX, scripts), false);
      assert.equal(isScriptsPath(join(root, 'other.js'), scripts), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// stripCredentials
// ---------------------------------------------------------------------------

describe('stripCredentials', () => {
  test('removes user:token@ from remote URLs', () => {
    assert.equal(
      stripCredentials('https://user:token@github.com/org/repo.git'),
      'https://github.com/org/repo.git'
    );
    assert.equal(stripCredentials('http://x:y@gitlab.com/org/repo.git'), 'http://gitlab.com/org/repo.git');
  });

  test('leaves URLs without credentials unchanged', () => {
    assert.equal(stripCredentials('https://github.com/org/repo.git'), 'https://github.com/org/repo.git');
    assert.equal(stripCredentials('git://host.com/repo.git'), 'git://host.com/repo.git');
  });
});

// ---------------------------------------------------------------------------
// parsePorcelainV1Z
// ---------------------------------------------------------------------------

describe('parsePorcelainV1Z', () => {
  test('splits rename/modify/add into categorized entries with mtimes', () => {
    const dir = makeTempGitRepo();
    try {
      write(join(dir, 'a.txt'), 'a');
      write(join(dir, 'b.txt'), 'b');
      write(join(dir, 'd.txt'), 'd');

      // R a2.txt\0a.txt\0  M b.txt\0  A d.txt\0
      const output = 'R  a2.txt\0a.txt\0 M b.txt\0A  d.txt\0';
      const entries = parsePorcelainV1Z(output, dir);

      assert.equal(entries.length, 3);

      // rename: a.txt -> a2.txt  (git emits new path first: R  new\0old\0)
      assert.equal(entries[0].status, 'R ');
      assert.equal(entries[0].oldPath, 'a.txt');
      assert.equal(entries[0].path, 'a2.txt');
      assert.equal(entries[0].category, 'modified');
      assert.equal(entries[0].staged, 'R');
      assert.equal(entries[0].unstaged, ' ');
      // rename destination does not exist on disk -> null mtime
      assert.equal(entries[0].mtime, null);

      // modified b.txt
      assert.equal(entries[1].status, ' M');
      assert.equal(entries[1].path, 'b.txt');
      assert.equal(entries[1].category, 'modified');
      assert.equal(entries[1].oldPath, undefined);

      // added d.txt
      assert.equal(entries[2].status, 'A ');
      assert.equal(entries[2].path, 'd.txt');
      assert.equal(entries[2].category, 'modified');

      // deleted file: D with no mtime (file absent)
      const del = parsePorcelainV1Z(' D gone.txt\0', dir);
      assert.equal(del.length, 1);
      assert.equal(del[0].category, 'deleted');
      assert.equal(del[0].mtime, null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('detects untracked ?? files', () => {
    const dir = makeTempGitRepo();
    try {
      const entries = parsePorcelainV1Z('?? new.txt\0', dir);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].category, 'untracked');
      assert.equal(entries[0].path, 'new.txt');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// gitRun
// ---------------------------------------------------------------------------

describe('gitRun', () => {
  test('runs read-only git via execFile and rejects disallowed subcommands', () => {
    const dir = makeTempGitRepo();
    try {
      const out = gitRun(dir, 'status', ['--porcelain=v1', '-z']);
      assert.ok(typeof out === 'string');

      // disallowed subcommand
      assert.throws(() => gitRun(dir, 'add', []));
      assert.throws(() => gitRun(dir, 'checkout', ['main']));

      // stash restricted to list/show
      assert.throws(() => gitRun(dir, 'stash', ['push']));
      assert.throws(() => gitRun(dir, 'stash', []));
      assert.doesNotThrow(() => gitRun(dir, 'stash', ['list']));
      writeFileSync(join(dir, 'st.txt'), 'x');
      execFileSync('git', ['add', 'st.txt'], { cwd: dir, stdio: 'pipe' });
      execFileSync('git', ['stash'], { cwd: dir, stdio: 'pipe' });
      assert.doesNotThrow(() => gitRun(dir, 'stash', ['show', 'stash@{0}']));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// gitRun read-only rules
// ---------------------------------------------------------------------------

describe('gitRun read-only rules', () => {
  const dir = makeTempGitRepo();
  execFileSync('git', ['remote', 'add', 'origin', join(dir, 'bare.git')], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['init', '--bare', '-q', join(dir, 'bare.git')], { stdio: 'pipe' });
  writeFileSync(join(dir, 's.txt'), 's');
  execFileSync('git', ['add', 's.txt'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 's'], { cwd: dir, stdio: 'pipe' });
  writeFileSync(join(dir, 'st.txt'), 'st');
  execFileSync('git', ['add', 'st.txt'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['stash'], { cwd: dir, stdio: 'pipe' });

  test('branch: allows reads, rejects create/delete/rename/write args', () => {
    // allowed reads
    assert.doesNotThrow(() => gitRun(dir, 'branch', ['--list']));
    assert.doesNotThrow(() => gitRun(dir, 'branch', ['-a']));
    assert.doesNotThrow(() => gitRun(dir, 'branch', ['-r']));
    assert.doesNotThrow(() => gitRun(dir, 'branch', ['-v']));
    assert.doesNotThrow(() => gitRun(dir, 'branch', ['-vv']));
    assert.doesNotThrow(() => gitRun(dir, 'branch', ['--format=short']));
    assert.doesNotThrow(() => gitRun(dir, 'branch', ['--no-color']));
    assert.doesNotThrow(() => gitRun(dir, 'branch', ['--show-current']));
    assert.doesNotThrow(() => gitRun(dir, 'branch', ['--contains', 'HEAD']));
    assert.doesNotThrow(() => gitRun(dir, 'branch', ['--merged', 'HEAD']));

    // rejections
    assert.throws(() => gitRun(dir, 'branch', ['new-branch']));
    assert.throws(() => gitRun(dir, 'branch', ['-d', 'old']));
    assert.throws(() => gitRun(dir, 'branch', ['-m', 'old', 'new']));
    assert.throws(() => gitRun(dir, 'branch', ['--set-upstream-to', 'origin/main']));
    assert.throws(() => gitRun(dir, 'branch', ['-u', 'origin/main']));
  });

  test('remote: allows [] / -v / get-url, rejects others', () => {
    assert.doesNotThrow(() => gitRun(dir, 'remote', []));
    assert.doesNotThrow(() => gitRun(dir, 'remote', ['-v']));
    assert.doesNotThrow(() => gitRun(dir, 'remote', ['get-url', 'origin']));
    assert.throws(() => gitRun(dir, 'remote', ['add', 'origin', 'x']));
    assert.throws(() => gitRun(dir, 'remote', ['set-url', 'origin', 'x']));
    assert.throws(() => gitRun(dir, 'remote', ['remove', 'origin']));
    assert.throws(() => gitRun(dir, 'remote', ['get-url']));
    assert.throws(() => gitRun(dir, 'remote', ['-v', 'extra']));
  });

  test('symbolic-ref: one positional read, more rejected', () => {
    assert.doesNotThrow(() => gitRun(dir, 'symbolic-ref', ['HEAD']));
    assert.throws(() => gitRun(dir, 'symbolic-ref', ['HEAD', 'refs/heads/main']));
  });

  test('format-patch: requires --stdout', () => {
    assert.throws(() => gitRun(dir, 'format-patch', ['-1']));
    assert.doesNotThrow(() => gitRun(dir, 'format-patch', ['--stdout', '-1']));
  });

  test('stash: only list/show first arg', () => {
    assert.throws(() => gitRun(dir, 'stash', ['push']));
    assert.throws(() => gitRun(dir, 'stash', ['drop', 'stash@{0}']));
    assert.doesNotThrow(() => gitRun(dir, 'stash', ['list']));
    assert.doesNotThrow(() => gitRun(dir, 'stash', ['show', 'stash@{0}']));
  });

  test('forbidden flags rejected for every subcommand', () => {
    const flags = [
      '--output',
      '-o',
      '--edit-description',
      '-d',
      '-D',
      '-m',
      '-M',
      '-c',
      '-C',
      '--delete',
      '--move',
      '--copy',
      '--set-upstream-to',
      '-u',
      '--unset-upstream',
    ];
    for (const f of flags) {
      assert.throws(() => gitRun(dir, 'status', [f]));
    }
  });
});
