import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';

import {
  lagosTime,
  redactError,
  ShiftLog,
  loadLatest,
  loadFindings,
  loadMenders,
  medicOfRound,
} from '../src/shift-log.ts';
import type { ShiftRound } from '../src/reporter.ts';
import type { MedicResult, MedicFinding } from '../src/medic.ts';
import type { RoundResults } from '../src/stages.ts';

let tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
  tempDirs = [];
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'shift-log-'));
  tempDirs.push(d);
  return d;
}
function medicResult(findings: MedicFinding[] = []): MedicResult {
  return { nightId: '2024-01-01', checkedAt: 'z', processes: [], jobs: [], findings } as unknown as MedicResult;
}
function shiftRound(round: number): ShiftRound {
  return { round, startedAt: 'a', finishedAt: 'b', files: 0, patches: 0, snapshotChanged: false, findings: 0, failed: [], fixed: 0 } as ShiftRound;
}
function writeRound(stateDir: string, nightId: string, r: number, file: string, data: unknown): void {
  const dir = join(stateDir, nightId, `round-${String(r).padStart(2, '0')}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), JSON.stringify(data), 'utf8');
}
function stageLog(status: 'completed' | 'completed-direct' | 'failed', round: number) {
  return { stage: 'scout', startedAt: 'a', finishedAt: 'b', status, durableRunId: null, counts: {}, round };
}

describe('lagosTime', () => {
  test('02:20', () => assert.strictEqual(lagosTime(Date.UTC(2024, 0, 1, 1, 20)), '02:20'));
  test('23:15 UTC -> 00:15 (wraps)', () => assert.strictEqual(lagosTime(Date.UTC(2024, 0, 1, 23, 15)), '00:15'));
});
describe('redactError', () => {
  test('api key', () => assert.strictEqual(redactError(new Error('token=secret-key'), 'secret-key'), 'token=[redacted]'));
  test('url creds', () => assert.strictEqual(redactError(new Error('https://user:pass@host/x'), 'nope'), 'https://host/x'));
  test('home folder', () => assert.strictEqual(redactError(new Error(`${homedir()}/file.txt`), ''), '~/file.txt'));
  test('first line only', () => assert.strictEqual(redactError(new Error('first\nsecond'), ''), 'first'));
  test('200 chars max', () => assert.strictEqual(redactError(new Error('a'.repeat(300)), '').length, 200));
});
describe('ShiftLog', () => {
  test('events are not in stages()', () => {
    const dir = tempDir();
    const log = new ShiftLog(join(dir, 'log.jsonl'));
    log.event('round-start', 1);
    log.stage({ stage: 'scout', startedAt: 'a', finishedAt: 'b', status: 'completed', durableRunId: null, counts: {}, round: 1 });
    assert.deepStrictEqual(log.stages().length, 1);
  });
  test('truncated last line repaired and skipped', () => {
    const dir = tempDir();
    const p = join(dir, 'log.jsonl');
    writeFileSync(p, '{"stage":"scout","status":"completed"}\n{"broken"', 'utf8');
    const log = new ShiftLog(p);
    assert.deepStrictEqual(log.stages().length, 1);
  });
});
describe('isDone', () => {
  test('completed and completed-direct', () => {
    const dir = tempDir();
    const log = new ShiftLog(join(dir, 'log.jsonl'));
    log.stage(stageLog('completed', 1));
    log.stage(stageLog('completed-direct', 1) as never);
    assert.ok(log.isDone('scout', 1));
  });
  test('failed is not done', () => {
    const dir = tempDir();
    const log = new ShiftLog(join(dir, 'log.jsonl'));
    log.stage(stageLog('failed', 1));
    assert.ok(!log.isDone('scout', 1));
  });
  test('other round not done', () => {
    const dir = tempDir();
    const log = new ShiftLog(join(dir, 'log.jsonl'));
    log.stage(stageLog('completed', 1));
    assert.ok(!log.isDone('scout', 2));
  });
});
describe('hasOpenRound', () => {
  test('true when start has no end', () => {
    const dir = tempDir();
    const log = new ShiftLog(join(dir, 'log.jsonl'));
    log.event('round-start', 1);
    assert.ok(log.hasOpenRound());
  });
  test('false when all ended', () => {
    const dir = tempDir();
    const log = new ShiftLog(join(dir, 'log.jsonl'));
    log.event('round-start', 1);
    log.event('round-end', 1);
    assert.ok(!log.hasOpenRound());
  });
});
describe('loadLatest', () => {
  test('newest per stage, falls back when newest lacks file', () => {
    const dir = tempDir();
    const nightId = '2024-01-01';
    const rounds: ShiftRound[] = [shiftRound(1), shiftRound(2)];
    writeRound(dir, nightId, 1, 'medic.json', medicResult([{ flag: 'crash-loop', subject: 'p', detail: 'old' }]));
    writeRound(dir, nightId, 1, 'mender.json', { outcome: 'old' });
    writeRound(dir, nightId, 2, 'medic.json', medicResult([{ flag: 'crash-loop', subject: 'p', detail: 'new' }]));
    const res: RoundResults = loadLatest(dir, nightId, rounds);
    assert.deepStrictEqual(res.medic?.findings?.[0].detail, 'new');
    assert.deepStrictEqual(res.mender, { outcome: 'old' });
  });
});
describe('loadFindings', () => {
  test('latest detail wins', () => {
    const dir = tempDir();
    const nightId = '2024-01-01';
    const rounds: ShiftRound[] = [shiftRound(1), shiftRound(2)];
    writeRound(dir, nightId, 1, 'medic.json', medicResult([{ flag: 'crash-loop', subject: 'p', detail: 'old' }]));
    writeRound(dir, nightId, 2, 'medic.json', medicResult([{ flag: 'crash-loop', subject: 'p', detail: 'new' }]));
    assert.deepStrictEqual(loadFindings(dir, nightId, rounds).get('crash-loop|p')?.detail, 'new');
  });
});
describe('medicOfRound', () => {
  test('null round 0', () => assert.strictEqual(medicOfRound(tempDir(), '2024-01-01', 0), null));
  test('null missing file', () => assert.strictEqual(medicOfRound(tempDir(), '2024-01-01', 5), null));
});
