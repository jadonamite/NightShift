import { test } from 'node:test';
import assert from 'node:assert';
import { anonymise } from '../src/dashboard/anonymise.ts';
import type { DashboardInput } from '../src/dashboard/data.ts';
import type { ScoutResult } from '../src/scout.ts';
import type { SaverResult } from '../src/saver.ts';
import type { MedicResult } from '../src/medic.ts';
import type { MenderResult } from '../src/mender.ts';
import type { ShiftInfo } from '../src/reporter.ts';

const createPrivateInput = (): DashboardInput => {
  const scout: ScoutResult = {
    nightId: 'night-private-123',
    scannedAt: '2024-01-15T10:00:00Z',
    repos: [
      {
        path: '/private-x/projects/private-x-repo',
        branch: 'private-x-feature-branch',
        detached: false,
        status: {
          modified: [{ path: 'private-x/src/private-x-file.ts', mtime: '2024-01-15T10:00:00Z' }],
          deleted: [],
          untracked: [{ path: 'private-x/new-private-x-file.ts', mtime: null }],
        },
        ahead: 2,
        behind: 1,
        branches: [
          { name: 'private-x-main', noUpstream: false, ahead: 0, behind: 0, lastCommitDate: '2024-01-14T10:00:00Z' },
          { name: 'private-x-develop', noUpstream: true, ahead: 5, behind: 0, lastCommitDate: '2024-01-13T10:00:00Z' },
        ],
        stashes: [
          { ref: 'stash@{0}', date: '2024-01-15T09:00:00Z', subject: 'private-x WIP on private-x-feature' },
        ],
        lastCommitDate: '2024-01-15T10:00:00Z',
        remotes: [
          { name: 'origin', url: 'https://private-x-github.com/private-x-user/private-x-repo.git' },
          { name: 'upstream', url: 'https://private-x-gitlab.com/private-x-org/private-x-repo.git' },
        ],
        needsSnapshot: true,
        error: 'private-x could not be read due to private-x permissions',
      },
    ],
  };

  const saver: SaverResult = {
    nightId: 'night-private-123',
    dryRun: true,
    reposScanned: 1,
    reposSaved: 1,
    repos: [
      {
        path: '/private-x/projects/private-x-repo',
        files: 10,
        patches: 5,
        skipped: [
          { path: 'private-x/secrets/private-x-api-key.txt', reason: 'private-x contains secret key' },
          { path: 'private-x/config/private-x-config.json', reason: 'private-x left out by user' },
        ],
        secretsRemoved: [
          { ruleId: 'generic-api-key', path: 'private-x/src/private-x-secrets.ts' },
        ],
      },
    ],
    secretsRemoved: 1,
    committed: false,
    pushed: false,
    outputPath: '/private-x/output/private-x-snapshot.patch',
    branch: 'private-x/snapshot-branch',
  };

  const medic: MedicResult = {
    nightId: 'night-private-123',
    checkedAt: '2024-01-15T10:00:00Z',
    processes: [
      {
        name: 'private-x-web-server',
        status: 'online',
        restarts: 3,
        unstableRestarts: 1,
        uptimeSince: '2024-01-10T10:00:00Z',
        cwd: '/private-x/apps/private-x-web',
      },
      {
        name: 'private-x-worker',
        status: 'errored',
        restarts: 10,
        unstableRestarts: 5,
        uptimeSince: '2024-01-14T10:00:00Z',
        cwd: '/private-x/apps/private-x-worker',
      },
    ],
    jobs: [
      {
        schedule: '0 * * * *',
        label: 'private-x-cron-job',
        intervalMinutes: 60,
        logPath: '/private-x/logs/private-x-cron.log',
        logMtime: '2024-01-15T09:00:00Z',
        errorLines: 5,
      },
    ],
    findings: [
      { flag: 'failing-cron', subject: 'private-x-cron-job', detail: 'private-x cron failed with private-x error' },
      { flag: 'crash-loop', subject: 'private-x-worker', detail: 'private-x worker crashes due to private-x bug' },
      { flag: 'stopped', subject: 'private-x-stopped-job', detail: 'private-x job is stopped' },
      { flag: 'stale-cron', subject: 'private-x-stale-cron', detail: 'private-x cron has not run' },
      { flag: 'pm2-unavailable', subject: 'pm2', detail: 'private-x pm2 not available' },
      { flag: 'crontab-unavailable', subject: 'crontab', detail: 'private-x crontab not available' },
    ],
  };

  const menders: MenderResult[] = [
    {
      nightId: 'night-private-123',
      checkedAt: '2024-01-15T10:00:00Z',
      openIssues: 5,
      issue: null,
      outcome: 'merged',
      reason: 'quality gate passed',
      pullRequest: 42,
      gate: 'OK',
      filesChanged: ['src/a.ts'],
      seconds: 30,
    },
  ];

  const shift: ShiftInfo = {
    startedAt: '2024-01-15T00:00:00Z',
    endedAt: '2024-01-15T01:00:00Z',
    resumes: 0,
    rounds: [
      {
        round: 1,
        startedAt: '2024-01-15T00:00:00Z',
        finishedAt: '2024-01-15T00:30:00Z',
        files: 10,
        patches: 5,
        snapshotChanged: true,
        findings: 3,
        failed: [],
        fixed: 2,
      },
    ],
  };

  return {
    nightId: 'night-private-123',
    generatedAt: '2024-01-15T10:00:00Z',
    dryRun: true,
    summary: 'private-x original summary with private-x data',
    scout,
    saver,
    medic,
    menders,
    shift,
  };
};

test('anonymise removes all private-x strings', () => {
  const input = createPrivateInput();
  const result = anonymise(input);
  const json = JSON.stringify(result);
  assert.ok(!json.includes('private-x'), `Found private-x in output: ${json}`);
});

test('anonymise preserves counts', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  assert.strictEqual(result.scout?.repos.length ?? 0, input.scout?.repos.length ?? 0);
  assert.strictEqual(result.saver?.repos.length ?? 0, input.saver?.repos.length ?? 0);
  assert.strictEqual(result.medic?.processes.length ?? 0, input.medic?.processes.length ?? 0);
  assert.strictEqual(result.medic?.jobs.length ?? 0, input.medic?.jobs.length ?? 0);
  assert.strictEqual(result.medic?.findings.length ?? 0, input.medic?.findings.length ?? 0);
  assert.strictEqual(result.menders.length, input.menders.length);
});

test('anonymise uses same repo name in scout and saver', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  const scoutRepoName = result.scout?.repos[0]?.path;
  const saverRepoName = result.saver?.repos[0]?.path;

  assert.ok(scoutRepoName, 'scout repo name should exist');
  assert.ok(saverRepoName, 'saver repo name should exist');
  assert.strictEqual(scoutRepoName, saverRepoName, 'Same repo should have same anonymised name in scout and saver');
});

test('anonymise preserves nightId, generatedAt, dryRun', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  assert.strictEqual(result.nightId, input.nightId);
  assert.strictEqual(result.generatedAt, input.generatedAt);
  assert.strictEqual(result.dryRun, input.dryRun);
});

test('anonymise sets public summary', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  assert.strictEqual(result.summary, 'This is a public sample. Names of projects, files and jobs are replaced.');
});

test('anonymise preserves menders and shift', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  assert.strictEqual(result.menders.length, input.menders.length);
  assert.strictEqual(result.shift?.startedAt, input.shift?.startedAt);
  assert.strictEqual(result.shift?.endedAt, input.shift?.endedAt);
  assert.strictEqual(result.shift?.resumes, input.shift?.resumes);
  assert.strictEqual(result.shift?.rounds.length, input.shift?.rounds.length);
});

test('anonymise replaces branch names consistently', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  const repo = result.scout?.repos[0];
  assert.ok(repo);
  assert.ok(repo.branch);
  assert.ok(!repo.branch.includes('private-x'));
  assert.strictEqual(repo.branch, 'branch 1');
});

test('anonymise replaces stash subjects', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  const repo = result.scout?.repos[0];
  assert.ok(repo);
  assert.strictEqual(repo.stashes.length, 1);
  assert.ok(!repo.stashes[0].subject.includes('private-x'));
  assert.strictEqual(repo.stashes[0].subject, 'stash 1');
});

test('anonymise clears remote URLs', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  const repo = result.scout?.repos[0];
  assert.ok(repo);
  for (const remote of repo.remotes) {
    assert.strictEqual(remote.url, '');
  }
});

test('anonymise normalises error message', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  const repo = result.scout?.repos[0];
  assert.ok(repo);
  assert.strictEqual(repo.error, 'could not be read');
});

test('anonymise maps skip reasons correctly', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  const repo = result.saver?.repos[0];
  assert.ok(repo);
  assert.strictEqual(repo.skipped[0].reason, 'possible secret');
  assert.strictEqual(repo.skipped[1].reason, 'left out');
});

test('anonymises medic process names and clears cwd', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  const processes = result.medic?.processes;
  assert.ok(processes);
  for (const proc of processes) {
    assert.ok(!proc.name.includes('private-x'));
    assert.strictEqual(proc.cwd, '');
  }
});

test('anonymises cron job labels and clears logPath', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  const jobs = result.medic?.jobs;
  assert.ok(jobs);
  for (const job of jobs) {
    assert.ok(!job.label.includes('private-x'));
    assert.strictEqual(job.logPath, null);
  }
});

test('anonymises finding subjects and uses standard details', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  const findings = result.medic?.findings;
  assert.ok(findings);
  for (const finding of findings) {
    assert.ok(!finding.subject.includes('private-x'));
    assert.ok(!finding.detail.includes('private-x'));
  }
});

test('anonymise sets saver outputPath to empty and branch to snapshot', () => {
  const input = createPrivateInput();
  const result = anonymise(input);

  assert.strictEqual(result.saver?.outputPath, '');
  assert.strictEqual(result.saver?.branch, 'snapshot');
});