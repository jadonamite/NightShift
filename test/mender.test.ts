import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseIssues,
  pickIssue,
  promptFor,
  gateOf,
  runMender,
} from '../src/mender.ts';
import type { MenderTools, MenderConfig, SonarIssue } from '../src/mender.ts';

function full(cmd: string, args: string[]): string {
  return `${cmd} ${args.join(' ')}`;
}

// Raw shape returned by the issues search endpoint (uses `component`, not `file`).
type RawIssue = { key?: unknown; rule?: unknown; severity?: unknown; component?: string; line?: unknown; message?: unknown };

interface Answer { stdout: string; code: number }

interface FakeOptions {
  issues?: RawIssue[];
  failFetch?: boolean;
  answers?: Record<string, Answer>;
  listAnswers?: unknown[];
}

function fakeTools(options: FakeOptions = {}): MenderTools & {
  calls: { cmd: string; args: string[]; cwd: string | undefined; seq: number }[];
  fetches: { url: string; seq: number }[];
  answers: Map<string, Answer>;
} {
  const calls: { cmd: string; args: string[]; cwd: string | undefined; seq: number }[] = [];
  const fetches: { url: string; seq: number }[] = [];
  const answers = new Map<string, Answer>([
    ['git status --porcelain', { stdout: ' M src/a.ts', code: 0 }],
    ['git diff --cached --name-only', { stdout: 'src/a.ts', code: 0 }],
    ['git diff --cached --numstat', { stdout: '1\t1\tsrc/a.ts', code: 0 }],
    ['git rev-parse HEAD', { stdout: 'abc123', code: 0 }],
    ['gh pr create', { stdout: 'https://github.com/o/r/pull/7', code: 0 }],
  ]);
  for (const [k, v] of Object.entries(options.answers ?? {})) answers.set(k, v);

  let listIndex = 0;
  const listAnswers = options.listAnswers ?? [];
  let seq = 0;

  const tools: MenderTools = {
    fetchJson: async (url: string) => {
      const s = ++seq;
      if (options.failFetch) throw new Error('fetch failed');
      if (url.includes('/api/issues/search')) {
        return { issues: options.issues ?? [] };
      }
      if (url.includes('/api/project_pull_requests/list')) {
        const ans = listAnswers[listIndex] ?? { pullRequests: [] };
        listIndex += 1;
        fetches.push({ url, seq: s });
        return ans;
      }
      return {};
    },
    run: async (cmd: string, args: string[], opts: { cwd?: string; timeoutMs: number }) => {
      const s = ++seq;
      calls.push({ cmd, args, cwd: opts?.cwd, seq: s });
      const f = full(cmd, args);
      for (const [key, val] of answers) {
        if (f.startsWith(key)) return val;
      }
      return { stdout: '', code: 0 };
    },
    sleep: async () => {
      await new Promise((r) => setTimeout(r, 1));
    },
  };
  return { ...tools, calls, fetches, answers };
}

function makeStateDir() {
  const dir = mkdtempSync(join(tmpdir(), 'mender-test-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function baseConfig(stateDir: string, tools: MenderTools): MenderConfig {
  return {
    roundId: 'round-1',
    stateDir,
    repo: 'github.com/o/r',
    projectKey: 'PROJ',
    dryRun: false,
    gateTimeoutMs: 1500,
    gatePollMs: 5,
    tools,
  };
}

// parseIssues reads the raw sonar `component` field and strips the project key.
const rawIssue: RawIssue = {
  key: 'ABC-1',
  rule: 'rule1',
  severity: 'MAJOR',
  component: 'src/a.ts',
  line: 1,
  message: 'fix it',
};
const parsedIssue: SonarIssue = {
  key: 'ABC-1',
  rule: 'rule1',
  severity: 'MAJOR',
  file: 'src/a.ts',
  line: 1,
  message: 'fix it',
};

describe('parseIssues', () => {
  it('keeps only src/*.ts and strips the project key', () => {
    const out = parseIssues({ issues: [
      { key: 'K1', rule: 'r1', severity: 'MAJOR', component: 'src/a.ts', line: 3, message: 'm' },
      { key: 'K2', rule: 'r2', severity: 'MINOR', component: 'proj:src/b.ts', line: 1, message: 'm2' },
      { key: 'K3', rule: 'r3', severity: 'INFO', component: 'lib/c.ts', line: 2, message: 'm3' },
      { key: 'K4', rule: 'r4', severity: 'ERROR', component: 'src/d.js', line: 5, message: 'm4' },
    ] });
    assert.deepEqual(out, [
      { key: 'K1', rule: 'r1', severity: 'MAJOR', file: 'src/a.ts', line: 3, message: 'm' },
      { key: 'K2', rule: 'r2', severity: 'MINOR', file: 'src/b.ts', line: 1, message: 'm2' },
    ]);
  });
});

describe('pickIssue', () => {
  const issues: SonarIssue[] = [
    { key: 'A', rule: 'r', severity: 'MINOR', file: 'src/z.ts', line: 5, message: 'm' },
    { key: 'B', rule: 'r', severity: 'MAJOR', file: 'src/a.ts', line: 5, message: 'm' },
    { key: 'C', rule: 'r', severity: 'MAJOR', file: 'src/a.ts', line: 2, message: 'm' },
    { key: 'D', rule: 'r', severity: 'BLOCKER', file: 'src/m.ts', line: 9, message: 'm' },
  ];

  it('orders by severity then file then line', () => {
    assert.equal(pickIssue(issues, new Set())?.key, 'D');
    assert.equal(pickIssue(issues, new Set(['D']))?.key, 'C');
    assert.equal(pickIssue(issues, new Set(['D', 'C']))?.key, 'B');
    assert.equal(pickIssue(issues, new Set(['D', 'C', 'B']))?.key, 'A');
  });

  it('returns null when everything is tried', () => {
    assert.equal(pickIssue(issues, new Set(['A', 'B', 'C', 'D'])), null);
  });
});

describe('gateOf', () => {
  it('wrong key, wrong sha, NONE, and OK', () => {
    assert.equal(
      gateOf({ pullRequests: [{ key: 'other', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'OK' } }] }, 7, 'abc123'),
      null,
    );
    assert.equal(
      gateOf({ pullRequests: [{ key: '7', commit: { sha: 'other' }, status: { qualityGateStatus: 'OK' } }] }, 7, 'abc123'),
      null,
    );
    assert.equal(
      gateOf({ pullRequests: [{ key: '7', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'NONE' } }] }, 7, 'abc123'),
      null,
    );
    assert.equal(
      gateOf({ pullRequests: [{ key: '7', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'OK' } }] }, 7, 'abc123'),
      'OK',
    );
    assert.equal(
      gateOf({ pullRequests: [{ key: '7', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'ERROR' } }] }, 7, 'abc123'),
      'ERROR',
    );
  });
});

describe('promptFor', () => {
  it('mentions the rule, severity, file, line and message', () => {
    const p = promptFor(parsedIssue);
    assert.ok(p.includes('rule1'));
    assert.ok(p.includes('MAJOR'));
    assert.ok(p.includes('src/a.ts'));
    assert.ok(p.includes('fix it'));
    assert.ok(p.includes('Only files under src/ may change'));
  });
});

describe('runMender', () => {
  it('3 no issues: nothing-to-do, no command', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({ issues: [] });
      const res = await runMender(baseConfig(dir, tools));
      assert.equal(res.outcome, 'nothing-to-do');
      assert.equal(res.reason, 'nothing to do');
      assert.equal(res.issue, null);
      assert.equal(res.openIssues, 0);
      assert.equal(res.nightId, 'round-1');
      assert.equal(tools.calls.length, 0);
    } finally {
      cleanup();
    }
  });

  it('4 dry run: no command, no mender-tried.json, issue reported', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({ issues: [rawIssue] });
      const res = await runMender({ ...baseConfig(dir, tools), dryRun: true });
      assert.equal(res.outcome, 'dry-run');
      assert.equal(res.reason, 'dry run');
      assert.deepEqual(res.issue, parsedIssue);
      assert.equal(tools.calls.length, 0);
      assert.equal(existsSync(join(dir, 'mender-tried.json')), false);
    } finally {
      cleanup();
    }
  });

  it('5 merged: gate OK then push to main, pullRequest 7', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({
        issues: [rawIssue],
        listAnswers: [
          { pullRequests: [{ key: '7', commit: { sha: 'old-sha' }, status: { qualityGateStatus: 'OK' } }] },
          { pullRequests: [{ key: '7', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'OK' } }] },
        ],
      });
      const res = await runMender(baseConfig(dir, tools));
      assert.equal(res.outcome, 'merged');
      assert.equal(res.reason, 'quality gate passed');
      assert.equal(res.pullRequest, 7);
      assert.equal(res.gate, 'OK');
      assert.equal(res.nightId, 'round-1');
      assert.deepEqual(res.filesChanged, ['src/a.ts']);
      const pushMain = tools.calls.filter(c => full(c.cmd, c.args) === 'git push origin abc123:refs/heads/main');
      assert.equal(pushMain.length, 1);
      const listFetches = tools.fetches.filter(f => f.url.includes('/api/project_pull_requests/list'));
      assert.equal(listFetches.length, 2);
      assert.ok(pushMain[0].seq > listFetches[listFetches.length - 1].seq);
    } finally {
      cleanup();
    }
  });

  it('6 a failing branch delete still gives merged', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({
        issues: [rawIssue],
        answers: {
          'git push origin --delete lantern/ABC-1': { stdout: '', code: 1 },
        },
        listAnswers: [
          { pullRequests: [{ key: '7', commit: { sha: 'old-sha' }, status: { qualityGateStatus: 'OK' } }] },
          { pullRequests: [{ key: '7', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'OK' } }] },
        ],
      });
      const res = await runMender(baseConfig(dir, tools));
      assert.equal(res.outcome, 'merged');
    } finally {
      cleanup();
    }
  });

  it('7 gate ERROR: nothing pushed to main, PR closed, reason quality gate failed', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({
        issues: [rawIssue],
        listAnswers: [
          { pullRequests: [{ key: '7', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'ERROR' } }] },
        ],
      });
      const res = await runMender(baseConfig(dir, tools));
      assert.equal(res.outcome, 'rejected');
      assert.equal(res.reason, 'quality gate failed');
      assert.equal(res.pullRequest, 7);
      assert.equal(res.gate, 'ERROR');
      assert.equal(tools.calls.filter(c => full(c.cmd, c.args) === 'git push origin abc123:refs/heads/main').length, 0);
      assert.ok(tools.calls.some(c => full(c.cmd, c.args) === 'gh pr close 7 --repo github.com/o/r --delete-branch'));
    } finally {
      cleanup();
    }
  });

  it('8 no gate result in time: reason no quality gate result in time', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({
        issues: [rawIssue],
        listAnswers: [
          { pullRequests: [{ key: '7', commit: { sha: 'old-sha' }, status: { qualityGateStatus: 'OK' } }] },
        ],
      });
      const res = await runMender(baseConfig(dir, tools));
      assert.equal(res.outcome, 'rejected');
      assert.equal(res.reason, 'no quality gate result in time');
      assert.equal(res.gate, 'timeout');
      assert.equal(tools.calls.filter(c => full(c.cmd, c.args) === 'git push origin abc123:refs/heads/main').length, 0);
      assert.ok(tools.calls.some(c => full(c.cmd, c.args) === 'gh pr close 7 --repo github.com/o/r --delete-branch'));
    } finally {
      cleanup();
    }
  });

  it('9 push to main refused: merge refused and closed', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({
        issues: [rawIssue],
        answers: {
          'git push origin abc123:refs/heads/main': { stdout: '', code: 1 },
        },
        listAnswers: [
          { pullRequests: [{ key: '7', commit: { sha: 'old-sha' }, status: { qualityGateStatus: 'OK' } }] },
          { pullRequests: [{ key: '7', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'OK' } }] },
        ],
      });
      const res = await runMender(baseConfig(dir, tools));
      assert.equal(res.outcome, 'rejected');
      assert.equal(res.reason, 'merge refused');
      assert.equal(res.pullRequest, 7);
      assert.equal(res.gate, 'OK');
      assert.ok(tools.calls.some(c => full(c.cmd, c.args) === 'gh pr close 7 --repo github.com/o/r --delete-branch'));
    } finally {
      cleanup();
    }
  });

  it('10 failing npm test: no command starts with git push', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({
        issues: [rawIssue],
        answers: {
          'npm test': { stdout: '', code: 1 },
        },
        listAnswers: [
          { pullRequests: [{ key: '7', commit: { sha: 'old-sha' }, status: { qualityGateStatus: 'OK' } }] },
          { pullRequests: [{ key: '7', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'OK' } }] },
        ],
      });
      const res = await runMender(baseConfig(dir, tools));
      assert.equal(res.outcome, 'rejected');
      assert.equal(res.reason, 'tests failed');
      assert.equal(tools.calls.filter(c => full(c.cmd, c.args).includes('refs/heads/main')).length, 0);
    } finally {
      cleanup();
    }
  });

  it('11 changed file test/a.test.ts: no push, reason changed files outside src', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({
        issues: [rawIssue],
        answers: {
          'git diff --cached --name-only': { stdout: 'test/a.test.ts', code: 0 },
        },
      });
      const res = await runMender(baseConfig(dir, tools));
      assert.equal(res.outcome, 'rejected');
      assert.equal(res.reason, 'changed files outside src');
      assert.equal(tools.calls.filter(c => full(c.cmd, c.args).includes('refs/heads/main')).length, 0);
    } finally {
      cleanup();
    }
  });

  it('12 no change: tirion ran four times, outcome no-change, no push', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({
        issues: [rawIssue],
        answers: {
          'git status --porcelain': { stdout: '', code: 0 },
          'git diff --cached --name-only': { stdout: '', code: 0 },
        },
      });
      const res = await runMender(baseConfig(dir, tools));
      assert.equal(res.outcome, 'no-change');
      assert.equal(res.reason, 'no change');
      assert.equal(tools.calls.filter(c => c.cmd === 'tirion').length, 4);
      assert.equal(tools.calls.filter(c => full(c.cmd, c.args).includes('refs/heads/main')).length, 0);
    } finally {
      cleanup();
    }
  });

  it('13 failed issue request: rejects, no mender.json', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({ failFetch: true });
      await assert.rejects(
        () => runMender(baseConfig(dir, tools)),
      );
      assert.equal(existsSync(join(dir, 'round-1', 'mender.json')), false);
    } finally {
      cleanup();
    }
  });

  it('14 second call returns the cached result without a command', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({
        issues: [rawIssue],
        listAnswers: [
          { pullRequests: [{ key: '7', commit: { sha: 'old-sha' }, status: { qualityGateStatus: 'OK' } }] },
          { pullRequests: [{ key: '7', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'OK' } }] },
        ],
      });
      const res1 = await runMender(baseConfig(dir, tools));
      const callsAfterFirst = tools.calls.length;
      const res2 = await runMender(baseConfig(dir, tools));
      assert.deepEqual(res2, res1);
      assert.equal(tools.calls.length, callsAfterFirst);
    } finally {
      cleanup();
    }
  });

  it('15 every command except gh repo clone has the clone as cwd', async () => {
    const { dir, cleanup } = makeStateDir();
    try {
      const tools = fakeTools({
        issues: [rawIssue],
        listAnswers: [
          { pullRequests: [{ key: '7', commit: { sha: 'old-sha' }, status: { qualityGateStatus: 'OK' } }] },
          { pullRequests: [{ key: '7', commit: { sha: 'abc123' }, status: { qualityGateStatus: 'OK' } }] },
        ],
      });
      await runMender(baseConfig(dir, tools));
      const cloneDir = join(dir, 'mender', 'repo');
      const parentDir = join(dir, 'mender');
      const cloneCalls = tools.calls.filter(c => c.cmd === 'gh' && c.args.includes('clone'));
      assert.equal(cloneCalls.length, 1);
      assert.equal(cloneCalls[0].cwd, parentDir);
      const nonClone = tools.calls.filter(c => !(c.cmd === 'gh' && c.args.includes('clone')));
      assert.ok(nonClone.length > 0);
      assert.ok(nonClone.every(c => c.cwd === cloneDir));
    } finally {
      cleanup();
    }
  });
});
