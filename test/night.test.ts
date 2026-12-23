import { describe, it } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNight } from '../src/night.ts';
import type { NightOptions } from '../src/night.ts';
import { readJson, roundIdOf, writeJson } from '../src/stages.ts';


type StageName = 'scout' | 'saver' | 'medic' | 'mender';
type Results = Partial<Record<StageName, (round: number) => object>>;

const NIGHT = '2026-12-22';
const NOW = new Date().toISOString();

function repo(path: string) {
  return {
    path,
    branch: 'main',
    detached: false,
    status: { modified: [{ path: 'a.ts', mtime: NOW }], deleted: [], untracked: [] },
    ahead: 0,
    behind: 0,
    branches: [],
    stashes: [],
    lastCommitDate: null,
    remotes: [],
    needsSnapshot: true,
  };
}

function fix(outcome: string) {
  return {
    nightId: NIGHT,
    checkedAt: NOW,
    openIssues: 3,
    issue: { key: `K-${outcome}`, rule: 'r', severity: 'MAJOR', file: `src/${outcome}.ts`, line: 1, message: 'm' },
    outcome,
    reason: '',
    pullRequest: null,
    gate: null,
    filesChanged: [],
    seconds: 1,
  };
}

function doneRound(n: number) {
  return { round: n, startedAt: NOW, finishedAt: NOW, files: 0, patches: 0, snapshotChanged: false, findings: 0, failed: [], fixed: 0 };
}

/** The log lines; a line cut off by a power loss is skipped. */
function parseLines(text: string): any[] {
  return text.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

const DEFAULTS: Record<StageName, () => object> = {
  scout: () => ({ nightId: NIGHT, scannedAt: NOW, repos: [repo('app')] }),
  saver: () => ({ nightId: NIGHT, dryRun: true, reposScanned: 1, reposSaved: 1, repos: [{ path: 'app', files: 2, patches: 1, skipped: [], secretsRemoved: [] }], secretsRemoved: 0, committed: false, pushed: false, outputPath: '', branch: 'x' }),
  medic: () => ({ nightId: NIGHT, checkedAt: NOW, processes: [], jobs: [], findings: [] }),
  mender: () => fix('nothing-to-do'),
};

function night(t: TestContext, results: Results = {}, change: Partial<NightOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'night-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stateDir = join(root, 'state');
  const runsDir = join(root, 'runs');
  const reportsDir = join(root, 'reports');
  for (const dir of [join(stateDir, NIGHT), runsDir, reportsDir]) mkdirSync(dir, { recursive: true });

  const calls: string[] = [];
  const stageFns: NonNullable<NightOptions['stageFns']> = {};
  for (const stage of ['scout', 'saver', 'medic', 'mender'] as const) {
    stageFns[stage] = async (round: number) => {
      calls.push(`${stage}:${round}`);
      const result = (results[stage] ?? DEFAULTS[stage])(round);
      writeJson(join(stateDir, roundIdOf(NIGHT, round), `${stage}.json`), result);
      return { ok: true };
    };
  }

  const options: NightOptions = {
    nightId: NIGHT,
    stateDir,
    runsDir,
    reportsDir,
    projectsRoot: root,
    scriptsDir: join(root, 'Scripts'),
    backupRemote: join(root, 'backup.git'),
    dryRun: true,
    apiKey: '',
    modelRetry: false,
    summarise: async () => 'Quiet night.',
    shiftMs: 0,
    roundMs: 50,
    pollMs: 20,
    recoverStaleAfterMs: 100,
    maxWaitMs: 200,
    stageFns,
    ...change,
  };

  const shiftJsonPath = join(stateDir, NIGHT, 'shift.json');
  const jsonlPath = join(runsDir, `${NIGHT}.jsonl`);
  const htmlPath = join(reportsDir, `${NIGHT}.html`);

  return {
    calls,
    run: () => runNight(options),
    log: () => parseLines(readFileSync(jsonlPath, 'utf8')),
    logText: () => readFileSync(jsonlPath, 'utf8'),
    state: () => readJson<any>(shiftJsonPath),
    html: () => readFileSync(htmlPath, 'utf8'),
    prepare(state: object, lines: string[]) {
      writeJson(shiftJsonPath, state);
      writeFileSync(jsonlPath, lines.join('\n'));
    },
    path: (...parts: string[]) => join(stateDir, ...parts),
  };
}

describe('night', () => {
  it('finishes every stage directly when the model cannot be reached', async (t) => {
    const fetchFns: Array<() => Promise<Response>> = [
      () => Promise.reject(new Error('no model')),
      () => new Promise(() => {}),
    ];
    for (const fetch of fetchFns) {
      const n = night(t, {}, { apiKey: 'test-key', fetch });
      const exit = await n.run();
      assert.strictEqual(exit, 0);
      const lines = stageLines(n);
      assert.strictEqual(lines.length, 5);
      assert(lines.every((line) => line.status === 'completed-direct'));
    }
  });

  it('rounds are spaced and the shift lasts its full time', async (t) => {
    const n = night(t, {}, { shiftMs: 1500, roundMs: 600 });
    const exit = await n.run();
    assert.strictEqual(exit, 0);
    const lines = n.log();
    const starts = lines.filter((line) => line.event === 'round-start');
    assert.strictEqual(starts.length, 3);
    for (let i = 1; i < starts.length; i++) {
      assert(new Date(starts[i].at).getTime() - new Date(starts[i - 1].at).getTime() >= 590);
    }
    const shiftStart = lines.find((line) => line.event === 'shift-start');
    const shiftEnd = lines.find((line) => line.event === 'shift-end');
    assert(shiftStart && shiftEnd);
    assert(new Date(shiftEnd.at).getTime() - new Date(shiftStart.at).getTime() >= 1500);
    assert.strictEqual(n.calls.filter((c) => c === 'scout:1').length, 1);
    assert.strictEqual(n.calls.filter((c) => c === 'scout:2').length, 1);
    assert.strictEqual(n.calls.filter((c) => c === 'scout:3').length, 1);
    assert(lines.some((line) => line.stage === 'reporter'));
  });

  it('a finished night is not run again', async (t) => {
    const n = night(t);
    assert.strictEqual(await n.run(), 0);
    const first = n.calls.length;
    assert.strictEqual(await n.run(), 0);
    assert.strictEqual(n.calls.length, first);
  });

  it('resumes in the middle of a round', async (t) => {
    const n = night(t);
    const startedAt = new Date(Date.now() - 100).toISOString();
    const lines = [
      JSON.stringify({ at: NOW, event: 'round-start', pid: 1, round: 1 }),
      JSON.stringify({ at: NOW, event: 'round-end', pid: 1, round: 1 }),
      JSON.stringify({ at: NOW, event: 'round-start', pid: 1, round: 2 }),
      JSON.stringify({ at: NOW, event: 'stage', pid: 1, stage: 'scout', round: 2, status: 'completed', counts: {} }),
      '{"at":"20',
    ];
    n.prepare({ startedAt, resumes: 0, rounds: [doneRound(1)], finished: false }, lines);
    writeJson(n.path(roundIdOf(NIGHT, 2), 'scout.json'), { nightId: NIGHT, scannedAt: NOW, repos: [repo('saved-before')] });
    const exit = await n.run();
    assert.strictEqual(exit, 0);
    assert(!n.calls.includes('scout:2'));
    assert(n.calls.includes('saver:2'));
    assert.strictEqual(n.state().resumes, 1);
    assert.strictEqual(n.state().startedAt, startedAt);
    assert(n.log().some((line) => line.event === 'shift-resume'));
    assert(n.html().includes('saved-before'));
  });

  it('only the report is made when the time is over', async (t) => {
    const n = night(t);
    const startedAt = new Date(Date.now() - 86400000).toISOString();
    const lines = [
      JSON.stringify({ at: NOW, event: 'round-start', pid: 1, round: 1 }),
      JSON.stringify({ at: NOW, event: 'round-end', pid: 1, round: 1 }),
    ];
    n.prepare({ startedAt, resumes: 0, rounds: [doneRound(1)], finished: false }, lines);
    const exit = await n.run();
    assert.strictEqual(exit, 0);
    assert.strictEqual(n.calls.length, 0);
    assert(n.html() !== '');
  });

  it('one failed saver does not stop the night and leaks nothing', async (t) => {
    const n = night(t, {
      saver: (round) => {
        if (round === 1) throw new Error('boom test-key https://bob:tok@host/x');
        return DEFAULTS.saver();
      },
    }, { shiftMs: 900, roundMs: 600, apiKey: 'test-key', fetch: () => Promise.reject(new Error('no model')) });
    assert.strictEqual(await n.run(), 0);
    assert(n.calls.includes('medic:1'));
    assert(!n.logText().includes('test-key'));
    assert(!n.logText().includes('tok@'));
    assert.deepStrictEqual(n.state().rounds[0].failed, ['saver']);
  });

  it('keeps findings and fixes of earlier rounds', async (t) => {
    const finding = { flag: 'stopped', subject: 'night-bot', detail: 'd' };
    const n = night(t, {
      medic: (round) => ({ ...DEFAULTS.medic(), findings: round === 1 ? [finding] : [] }),
      mender: (round) => fix(round === 1 ? 'merged' : 'rejected'),
    }, { shiftMs: 900, roundMs: 600 });
    assert.strictEqual(await n.run(), 0);
    assert(n.html().includes('night-bot'));
    assert(n.html().includes('src/merged.ts'));
    assert(n.html().includes('src/rejected.ts'));
    assert.strictEqual(n.state().rounds[0].fixed, 1);
    assert.strictEqual(n.state().rounds[1].fixed, 0);
  });

  it('a failed mender does not fail the night', async (t) => {
    const n = night(t, {
      mender: () => { throw new Error('mender boom'); },
    });
    const exit = await n.run();
    assert.strictEqual(exit, 0);
    assert.deepStrictEqual(n.state().rounds[0].failed, ['mender']);
  });
});

function stageLines(n: ReturnType<typeof night>) {
  return n.log().filter((line) => line.stage !== undefined);
}
