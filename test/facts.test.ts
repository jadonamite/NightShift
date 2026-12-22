import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  plural,
  changedCount,
  oldestChange,
  daysBetween,
  unpushed,
  dayMonth,
  longDay,
  clock,
  sum,
  fixRow,
  secretFiles,
} from '../src/dashboard/facts.ts';
import type { MenderResult } from '../src/mender.ts';
import type { RepoState } from '../src/scout.ts';

function repoWith(status: RepoState['status']): RepoState {
  return { path: 'app', branch: 'main', detached: false, status, ahead: 0, behind: 0, branches: [], stashes: [], lastCommitDate: null, remotes: [], needsSnapshot: true };
}

test('plural: formats singular and plural with en-GB locale', () => {
  assert.equal(plural(1, 'file', 'files'), '1 file');
  assert.equal(plural(1200, 'file', 'files'), '1,200 files');
});

test('changedCount: sums modified, deleted, and untracked', () => {
  const repo = repoWith({
      modified: [{ path: 'a.ts', mtime: '2024-01-01T00:00:00Z' }, { path: 'b.ts', mtime: '2024-01-01T00:00:00Z' }],
      deleted: [{ path: 'c.ts', mtime: '2024-01-01T00:00:00Z' }],
      untracked: [{ path: 'd.ts', mtime: '2024-01-01T00:00:00Z' }, { path: 'e.ts', mtime: '2024-01-01T00:00:00Z' }],
  });
  assert.equal(changedCount(repo), 5);
});

test('oldestChange: returns oldest mtime among changed files', () => {
  const repo = repoWith({
      modified: [{ path: 'a.ts', mtime: '2024-01-03T00:00:00Z' }],
      deleted: [{ path: 'b.ts', mtime: '2024-01-01T00:00:00Z' }],
      untracked: [{ path: 'c.ts', mtime: '2024-01-02T00:00:00Z' }],
  });
  const result = oldestChange(repo);
  assert.ok(result instanceof Date);
  assert.equal(result!.toISOString(), '2024-01-01T00:00:00.000Z');
});

test('oldestChange: ignores null and invalid dates', () => {
  const repo = repoWith({
      modified: [{ path: 'a.ts', mtime: null }, { path: 'b.ts', mtime: 'invalid' }],
      deleted: [{ path: 'c.ts', mtime: '2024-01-01T00:00:00Z' }],
      untracked: [],
  });
  const result = oldestChange(repo);
  assert.ok(result instanceof Date);
  assert.equal(result!.toISOString(), '2024-01-01T00:00:00.000Z');
});

test('oldestChange: returns null when no valid dates', () => {
  const repo = repoWith({
      modified: [{ path: 'a.ts', mtime: null }],
      deleted: [{ path: 'b.ts', mtime: null }],
      untracked: [{ path: 'c.ts', mtime: null }],
  });
  assert.equal(oldestChange(repo), null);
});

test('daysBetween: whole days difference, at least 0', () => {
  const older = new Date('2024-01-01T00:00:00Z');
  const newer = new Date('2024-01-03T23:59:59Z');
  assert.equal(daysBetween(older, newer), 2);
  // reversed order returns 0
  assert.equal(daysBetween(newer, older), 0);
});

test('unpushed: returns branches with noUpstream', () => {
  const repo = {
    path: 'app', branch: 'main', detached: false,
    status: { modified: [], deleted: [], untracked: [] } as RepoState['status'],
    ahead: 0, behind: 0,
    branches: [
      { name: 'main', noUpstream: false, ahead: 0, behind: 0, lastCommitDate: null },
      { name: 'feature', noUpstream: true, ahead: 5, behind: 0, lastCommitDate: null },
      { name: 'dev', noUpstream: false, ahead: 2, behind: 1, lastCommitDate: null },
    ],
    stashes: [], lastCommitDate: null, remotes: [], needsSnapshot: true,
  };
  const result = unpushed(repo);
  assert.equal(result.length, 1);
  assert.equal(result[0].name, 'feature');
});

test('dayMonth: formats date in Lagos time', () => {
  // 2024-12-25T00:00:00Z = 2024-12-25T01:00:00+01:00 in Lagos
  const result = dayMonth('2024-12-25T00:00:00Z');
  assert.ok(result.includes('25'));
  assert.ok(result.includes('Dec'));
});

test('longDay: parses YYYY-MM-DD as UTC and formats in UTC', () => {
  const result = longDay('2024-12-22');
  assert.ok(result.includes('22'));
  assert.ok(result.includes('December'));
});

test('clock: formats time in Lagos time with h23', () => {
  // 2024-12-25T14:20:00Z = 2024-12-25T15:20:00+01:00 in Lagos
  const result = clock('2024-12-25T14:20:00Z');
  assert.equal(result, '15:20');
});

test('sum: applies value function to each item and sums', () => {
  const items = [1, 2, 3, 4];
  const result = sum(items, (x) => x * 2);
  assert.equal(result, 20);
});

test('fixRow: formats name as "rule in file" and meta with reason and PR', () => {
  const result: MenderResult = {
    nightId: '2024-12-22',
    checkedAt: '2024-12-22T00:00:00Z',
    openIssues: 1,
    issue: { key: 'key', rule: 'typescript:S7773', severity: 'MAJOR', file: 'src/medic.ts', line: 10, message: 'msg' },
    outcome: 'merged',
    reason: 'quality gate passed',
    pullRequest: 7,
    gate: 'OK',
    filesChanged: ['src/medic.ts'],
    seconds: 30,
  };
  const row = fixRow(result);
  assert.equal(row.name, 'typescript:S7773 in src/medic.ts');
  assert.equal(row.meta, 'quality gate passed, pull request 7');
});

test('fixRow: uses "Unknown issue" when issue is null', () => {
  const result: MenderResult = {
    nightId: '2024-12-22',
    checkedAt: '2024-12-22T00:00:00Z',
    openIssues: 0,
    issue: null,
    outcome: 'nothing-to-do',
    reason: 'nothing to do',
    pullRequest: null,
    gate: null,
    filesChanged: [],
    seconds: 0,
  };
  const row = fixRow(result);
  assert.equal(row.name, 'Unknown issue');
  assert.equal(row.meta, 'nothing to do');
});

test('secretFiles: counts each file once', () => {
  const found = secretFiles({
    path: 'app', files: 0, patches: 0, skipped: [],
    secretsRemoved: [
      { ruleId: 'generic-api-key', path: 'a.env' },
      { ruleId: 'private-key', path: 'a.env' },
      { ruleId: 'generic-api-key', path: 'b.env' },
    ],
  });
  assert.deepEqual(found.map((finding) => finding.path), ['a.env', 'b.env']);
});
