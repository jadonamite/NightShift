import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  statSync,
} from 'node:fs';

import {
  parsePm2,
  flagPm2,
  isLexicallyUnder,
  parseCrontab,
  logTargetOf,
  estimateIntervalMinutes,
  countErrorLines,
  cronLabel,
  runMedic,
  type MedicResult,
  type MedicConfig,
  type Pm2Process,
} from '../src/medic.ts';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function write(p: string, content: string): void {
  writeFileSync(p, content, { encoding: 'utf8' });
}

// ---------------------------------------------------------------------------
// parsePm2
// ---------------------------------------------------------------------------

describe('parsePm2', () => {
  const scriptsDir = '/home/u/Projects/Scripts';

  test('copies only allowed fields and never leaks secrets', () => {
    const jlist = JSON.stringify([
      {
        name: 'worker',
        pm2_env: {
          status: 'online',
          restart_time: 1,
          unstable_restarts: 0,
          pm_uptime: 1700000000000,
          pm_cwd: '/home/u/Projects/Scripts/worker',
          API_KEY: 'should-not-appear',
        },
      },
      {
        name: 'db',
        pm2_env: { status: 'stopped', restart_time: 0 },
      },
    ]);
    const result = parsePm2(jlist, scriptsDir);
    assert.equal(JSON.stringify(result).includes('should-not-appear'), false);
    assert.equal(JSON.stringify(result).includes('API_KEY'), false);
    assert.deepEqual(result, [
      {
        name: 'worker',
        status: 'online',
        restarts: 1,
        unstableRestarts: 0,
        uptimeSince: '2023-11-14T22:13:20.000Z',
        cwd: '[Scripts]',
      },
      {
        name: 'db',
        status: 'stopped',
        restarts: 0,
        unstableRestarts: 0,
        uptimeSince: null,
        cwd: '',
      },
    ]);
  });

  test('parses from the first line that starts with [', () => {
    const jlist = 'some log line\n[{"name":"a","pm2_env":{"status":"online","restart_time":1}}]\n';
    const result = parsePm2(jlist, scriptsDir);
    assert.equal(result.length, 1);
    assert.equal(result[0].name, 'a');
  });

  test('throws pm2 jlist output not parseable with no excerpt', () => {
    assert.throws(
      () => parsePm2('not json at all', scriptsDir),
      new Error('pm2 jlist output not parseable'),
    );
    assert.throws(
      () => parsePm2('[not json', scriptsDir),
      new Error('pm2 jlist output not parseable'),
    );
  });

  test('reports [Scripts] when pm_cwd is equal to or under scriptsDir', () => {
    const equal = parsePm2(
      JSON.stringify([{ name: 'x', pm2_env: { status: 'online', restart_time: 0, pm_cwd: scriptsDir } }]),
      scriptsDir,
    );
    assert.equal(equal[0].cwd, '[Scripts]');

    const under = parsePm2(
      JSON.stringify([{ name: 'x', pm2_env: { status: 'online', restart_time: 0, pm_cwd: scriptsDir + '/sub' } }]),
      scriptsDir,
    );
    assert.equal(under[0].cwd, '[Scripts]');
  });

  test('reports raw cwd when not under scriptsDir', () => {
    const out = parsePm2(
      JSON.stringify([{ name: 'x', pm2_env: { status: 'online', restart_time: 0, pm_cwd: '/home/u/other' } }]),
      scriptsDir,
    );
    assert.equal(out[0].cwd, '/home/u/other');
  });
});

// ---------------------------------------------------------------------------
// flagPm2
// ---------------------------------------------------------------------------

describe('flagPm2', () => {
  const base = (name: string, status: string, restarts: number): Pm2Process => ({
    name,
    status,
    restarts,
    unstableRestarts: 0,
    uptimeSince: null,
    cwd: '',
  });

  test('crash-loop for errored / waiting restart', () => {
    const now = [base('a', 'errored', 0)];
    const f = flagPm2(null, now);
    assert.equal(f.length, 1);
    assert.equal(f[0].flag, 'crash-loop');
  });

  test('stopped for stopped status', () => {
    const now = [base('a', 'stopped', 0)];
    const f = flagPm2(null, now);
    assert.equal(f[0].flag, 'stopped');
  });

  test('crash-loop when restarts grew by >= 10', () => {
    const prev = [base('a', 'online', 1)];
    const now = [base('a', 'online', 12)];
    const f = flagPm2(prev, now);
    assert.equal(f.length, 1);
    assert.equal(f[0].flag, 'crash-loop');
  });

  test('no flag when restarts grew less than 10', () => {
    const prev = [base('a', 'online', 1)];
    const now = [base('a', 'online', 5)];
    assert.equal(flagPm2(prev, now).length, 0);
  });

  test('at most one finding per process', () => {
    const prev = [base('a', 'online', 0)];
    const now = [base('a', 'errored', 15)];
    assert.equal(flagPm2(prev, now).length, 1);
  });

  test('with no prev, growth is not evaluated', () => {
    const now = [base('a', 'online', 100)];
    assert.equal(flagPm2(null, now).length, 0);
  });

  test('restarts lower than prev => growth 0', () => {
    const prev = [base('a', 'online', 100)];
    const now = [base('a', 'online', 5)];
    assert.equal(flagPm2(prev, now).length, 0);
  });
});

// ---------------------------------------------------------------------------
// isLexicallyUnder
// ---------------------------------------------------------------------------

describe('isLexicallyUnder', () => {
  test('equal, under, and sibling not under', () => {
    const d = '/home/u/Projects/Scripts';
    assert.equal(isLexicallyUnder(d, d), true);
    assert.equal(isLexicallyUnder(d + '/sub', d), true);
    assert.equal(isLexicallyUnder(d + 'X', d), false);
    assert.equal(isLexicallyUnder('/home/u/other', d), false);
  });
});

// ---------------------------------------------------------------------------
// estimateIntervalMinutes
// ---------------------------------------------------------------------------

describe('estimateIntervalMinutes', () => {
  const cases: Array<[string, number | null]> = [
    ['17 * * * *', 60],
    ['*/5 * * * *', 5],
    ['0 7 * * *', 1440],
    ['0 9 * * 1-5', 4320],
    ['0 9-17 * * *', 960],
    ['0 0 1 * *', 44640],
    ['@reboot', null],
    ['not a schedule', null],
  ];

  for (const [schedule, expected] of cases) {
    test(schedule, () => {
      assert.equal(estimateIntervalMinutes(schedule), expected);
    });
  }
});

// ---------------------------------------------------------------------------
// parseCrontab
// ---------------------------------------------------------------------------

describe('parseCrontab', () => {
  test('skips blanks, comments, env lines; preserves command', () => {
    const text = `
# comment

API_KEY=secret
*/5 * * * * /path/to/script.sh >> /var/log/x.log
0 0 * * * echo hi
@daily /job.js
`;
    const jobs = parseCrontab(text);
    assert.equal(jobs.length, 3);
    assert.equal(jobs[0].schedule, '*/5 * * * *');
    assert.equal(jobs[0].command, ' /path/to/script.sh >> /var/log/x.log');
    assert.equal(jobs[1].schedule, '0 0 * * *');
    assert.equal(jobs[1].command, ' echo hi');
    assert.equal(jobs[2].schedule, '@daily');
    assert.equal(jobs[2].command, '/job.js');
  });

  test('@reboot is parsed as a schedule', () => {
    const jobs = parseCrontab('@reboot /start.sh');
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].schedule, '@reboot');
  });
});

// ---------------------------------------------------------------------------
// cronLabel
// ---------------------------------------------------------------------------

describe('cronLabel', () => {
  test('basename of first script-word', () => {
    assert.equal(cronLabel('/path/to/script.sh arg'), 'script.sh');
    assert.equal(cronLabel('node ./jobs/foo.js'), 'foo.js');
    assert.equal(cronLabel('"quoted.ts" x'), 'quoted.ts');
  });

  test('falls back to first non-env/cd/&& word', () => {
    assert.equal(cronLabel('cd /dir && python main.py'), 'main.py');
    assert.equal(cronLabel('API_KEY=x run --foo'), 'run');
  });

  test('invalid label -> job', () => {
    assert.equal(cronLabel('some!! weird command'), 'job');
  });
});

// ---------------------------------------------------------------------------
// logTargetOf
// ---------------------------------------------------------------------------

describe('logTargetOf', () => {
  test('last stdout redirect target', () => {
    assert.equal(logTargetOf('cmd >> /var/log/a.log'), '/var/log/a.log');
    assert.equal(logTargetOf('cmd >/var/log/a.log'), '/var/log/a.log');
    assert.equal(logTargetOf('cmd 1>> /var/log/a.log'), '/var/log/a.log');
    assert.equal(logTargetOf('cmd &>> /var/log/a.log'), '/var/log/a.log');
    assert.equal(logTargetOf('cmd >> "a.log" > /b.log'), '/b.log');
    assert.equal(logTargetOf('cmd >> /var/log/a.log 2>&1'), '/var/log/a.log');
    assert.equal(logTargetOf('cmd 2>err.log'), null);
    assert.equal(logTargetOf('cmd > /dev/null'), null);
    assert.equal(logTargetOf('cmd > relative.log'), null);
    assert.equal(logTargetOf('cmd > ~/x.log', '/home/me'), '/home/me/x.log');
    assert.equal(logTargetOf('cmd > ~/x.log'), homedir() + '/x.log');
    assert.equal(logTargetOf('no redirect here'), null);
  });

  test('expands $HOME/ and ${HOME}/', () => {
    assert.equal(logTargetOf('cmd > $HOME/x.log', '/home/me'), '/home/me/x.log');
    assert.equal(logTargetOf('cmd > ${HOME}/x.log', '/home/me'), '/home/me/x.log');
  });
});

// ---------------------------------------------------------------------------
// countErrorLines
// ---------------------------------------------------------------------------

describe('countErrorLines', () => {
  test('counts markers in the last 50 lines', () => {
    let text = '';
    for (let i = 0; i < 60; i++) text += `line ${i}\n`;
    text += 'Error: boom\nfailed to connect\nTraceback (most recent)\n';
    assert.equal(countErrorLines(text), 3);
  });

  test('case-sensitive and substring Cannot / ENOENT', () => {
    assert.equal(countErrorLines('error: lowercase\nENOENT: no such\nCannot open\n'), 2);
  });
});

// ---------------------------------------------------------------------------
// runMedic
// ---------------------------------------------------------------------------

describe('runMedic', () => {
  const scriptsDir = join(tmpdir(), 'ns-medic-scripts');
  const pm2Home = join(tmpdir(), 'ns-medic-pm2home');

  function makeExecutable(dir: string, name: string, content: string): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), content, { mode: 0o755 });
  }

  test('no pm2.pid => pm2 is not executed; pm2-unavailable finding', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ns-medic-'));
    const binDir = join(root, 'bin');
    mkdirSync(binDir, { recursive: true });

    // pm2Home without a pm2.pid => daemon not running => pm2 must not be executed.
    const marker = join(pm2Home, 'pm2-was-run');
    if (existsSync(marker)) rmSync(marker, { force: true });

    const oldPath = process.env.PATH;
    process.env.PATH = binDir;
    try {
      const cfg: MedicConfig = {
        nightId: '2024-01-02',
        stateDir: join(root, 'state'),
        scriptsDir,
        now: new Date('2024-01-02T08:00:00Z'),
        pm2Home,
      };

      const result = (await runMedic(cfg)) as MedicResult;

      // pm2 was not executed (no daemon): pm2-unavailable finding instead.
      const pm2Findings = result.findings.filter((f) => f.flag === 'pm2-unavailable');
      assert.equal(pm2Findings.length, 1);
      assert.equal(pm2Findings[0].subject, 'pm2');
      assert.equal(result.processes.length, 0);

      // no marker => fake pm2 not executed
      assert.equal(existsSync(marker), false);

      // redacted: command text and log text never appear in written medic.json
      const cached = JSON.parse(
        readFileSync(join(cfg.stateDir, cfg.nightId, 'medic.json'), 'utf8'),
      ) as MedicResult;
      const serialized = JSON.stringify(cached);
      assert.equal(serialized.includes('everything fine'), false);
    } finally {
      process.env.PATH = oldPath;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('with live pm2 daemon, pm2 is executed and flags are produced', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ns-medic2-'));
    const binDir = join(root, 'bin');
    mkdirSync(binDir, { recursive: true });

    makeExecutable(
      binDir,
      'pm2',
      '#!/bin/sh\necho \'[{"name":"worker","pm2_env":{"status":"errored","restart_time":50,"unstable_restarts":2,"pm_uptime":1700000000000,"pm_cwd":"' +
        scriptsDir +
        '"}}]\'\n',
    );
    // crontab exits 1 (no crontab) -> crontab-unavailable
    makeExecutable(binDir, 'crontab', '#!/bin/sh\nexit 1\n');

    // pid file with current pid => daemon alive
    mkdirSync(pm2Home, { recursive: true });
    writeFileSync(join(pm2Home, 'pm2.pid'), String(process.pid), { mode: 0o644 });

    const oldPath = process.env.PATH;
    process.env.PATH = binDir;
    try {
      const cfg: MedicConfig = {
        nightId: '2024-01-03',
        stateDir: join(root, 'state'),
        scriptsDir,
        now: new Date('2024-01-03T08:00:00Z'),
        pm2Home,
      };

      const result = (await runMedic(cfg)) as MedicResult;

      // pm2 was executed -> one errored process, crash-loop finding
      assert.equal(result.processes.length, 1);
      assert.equal(result.processes[0].name, 'worker');
      assert.equal(result.processes[0].status, 'errored');
      assert.equal(result.processes[0].restarts, 50);
      assert.equal(result.processes[0].cwd, '[Scripts]');

      const crashFindings = result.findings.filter((f) => f.flag === 'crash-loop');
      assert.equal(crashFindings.length, 1);
      assert.equal(crashFindings[0].subject, 'worker');

      // crontab exited 1 -> crontab-unavailable
      const cronFindings = result.findings.filter((f) => f.flag === 'crontab-unavailable');
      assert.equal(cronFindings.length, 1);
      assert.equal(cronFindings[0].subject, 'crontab');

      // redacted: command text not in cached output (process names are allowed)
      const cached = JSON.parse(
        readFileSync(join(cfg.stateDir, cfg.nightId, 'medic.json'), 'utf8'),
      ) as MedicResult;
      assert.equal(JSON.stringify(cached).includes('/home/u/job.sh'), false);
    } finally {
      process.env.PATH = oldPath;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
