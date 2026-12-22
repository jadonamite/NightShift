import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboard } from '../src/dashboard/data.ts';
import type { DashboardInput } from '../src/dashboard/data.ts';
import { renderDashboard } from '../src/dashboard/render.ts';

function input(change: Partial<DashboardInput> = {}): DashboardInput {
  return {
    nightId: '2026-12-22',
    generatedAt: '2026-12-22T20:00:00.000Z',
    dryRun: false,
    summary: 'All good.',
    scout: {
      nightId: '2026-12-22',
      scannedAt: '2026-12-22T20:00:00.000Z',
      repos: [
        {
          path: 'app',
          branch: 'main',
          detached: false,
          status: {
            modified: [
              { path: 'src/a.ts', mtime: '2026-11-01T00:00:00.000Z' },
              { path: 'src/b.ts', mtime: '2026-11-01T00:00:00.000Z' },
              { path: 'src/c.ts', mtime: '2026-11-01T00:00:00.000Z' },
            ],
            deleted: [],
            untracked: [],
          },
          ahead: 0,
          behind: 0,
          branches: [
            { name: 'main', noUpstream: true, ahead: 0, behind: 0, lastCommitDate: null },
          ],
          stashes: [{ ref: 'stash@{0}', date: '2026-12-01T00:00:00.000Z', subject: 'WIP' }],
          lastCommitDate: null,
          remotes: [],
          needsSnapshot: true,
        },
        {
          path: 'lib',
          branch: 'main',
          detached: false,
          status: { modified: [], deleted: [], untracked: [] },
          ahead: 0,
          behind: 0,
          branches: [],
          stashes: [],
          lastCommitDate: null,
          remotes: [],
          needsSnapshot: false,
        },
      ],
    },
    saver: {
      nightId: '2026-12-22',
      dryRun: false,
      reposScanned: 2,
      reposSaved: 1,
      repos: [
        {
          path: 'app',
          files: 3,
          patches: 1,
          skipped: [{ path: 'secret', reason: 'possible secret' }],
          secretsRemoved: [{ ruleId: 'some-rule', path: 'secret' }],
        },
      ],
      secretsRemoved: 1,
      committed: true,
      pushed: false,
      outputPath: '',
      branch: 'snapshot',
    },
    medic: {
      nightId: '2026-12-22',
      checkedAt: '2026-12-22T20:00:00.000Z',
      processes: [],
      jobs: [],
      findings: [
        { flag: 'failing-cron', subject: 'nightly-cron', detail: 'The last run ended with errors.' },
      ],
    },
    menders: [],
    shift: {
      startedAt: '2026-12-22T19:00:00.000Z',
      endedAt: '2026-12-22T20:00:00.000Z',
      resumes: 0,
      rounds: [
        {
          round: 1,
          startedAt: '2026-12-22T19:00:00.000Z',
          finishedAt: '2026-12-22T19:20:00.000Z',
          files: 5,
          patches: 2,
          snapshotChanged: true,
          findings: 1,
          failed: [],
          fixed: 1,
        },
        {
          round: 2,
          startedAt: '2026-12-22T19:30:00.000Z',
          finishedAt: '2026-12-22T19:50:00.000Z',
          files: 3,
          patches: 1,
          snapshotChanged: false,
          findings: 0,
          failed: [],
          fixed: 0,
        },
      ],
    },
    ...change,
  };
}

test('buildDashboard: name is long day of nightId', () => {
  const data = buildDashboard(input());
  assert.equal(data.name, '22 December');
});

test('buildDashboard: hero values and delta', () => {
  const data = buildDashboard(input());
  assert.equal(data.hero[0].key, 'unfinished');
  assert.equal(data.hero[0].value, 3);
  assert.equal(data.hero[0].delta, 'in 1 of 2 projects');
  assert.equal(data.hero[1].key, 'saved');
  assert.equal(data.hero[1].value, 4);
  assert.equal(data.hero[2].key, 'held');
  assert.equal(data.hero[2].value, 1);
});

test('buildDashboard: gauge is 100 normally', () => {
  const data = buildDashboard(input());
  assert.equal(data.gauge.pct, 100);
});

test('buildDashboard: gauge is 0 when saver is null', () => {
  const data = buildDashboard(input({ saver: null }));
  assert.equal(data.gauge.pct, 0);
});

test('buildDashboard: gauge is 100 when no repo needs a snapshot', () => {
  const data = buildDashboard(input({ scout: null }));
  assert.equal(data.gauge.pct, 100);
});

test('buildDashboard: tabs have 3 tiles each and exactly the second is glass', () => {
  const data = buildDashboard(input());
  for (const tab of data.tabs) {
    assert.equal(tab.tiles.length, 3);
    assert.equal(tab.tiles[1].glass, true);
    assert.equal(tab.tiles[0].glass, undefined);
    assert.equal(tab.tiles[2].glass, undefined);
  }
});

test('buildDashboard: attention order', () => {
  const data = buildDashboard(input());
  assert.equal(data.attention[0].title, '1 file in app may hold secrets');
  assert.equal(data.attention[0].why, 'Kept out of the backup.');
  assert.equal(data.attention[1].title, 'nightly-cron is failing');
  assert.equal(data.attention[3].title, 'app has old unsaved work');
  assert.equal(data.attention[3].why, 'Oldest change is 51 days old.');
});

test('buildDashboard: pushed false adds backup not uploaded, not when dryRun', () => {
  const withUpload = buildDashboard(input());
  assert.ok(
    withUpload.attention.some((item) => item.title === 'The backup was not uploaded'),
    'expected backup not uploaded when pushed false and not dryRun',
  );

  const dry = buildDashboard(input({ dryRun: true }));
  assert.ok(
    !dry.attention.some((item) => item.title === 'The backup was not uploaded'),
    'expected no backup not uploaded when dryRun',
  );
});

test('buildDashboard: null scout, saver and medic give three did not finish items', () => {
  const data = buildDashboard(input({ scout: null, saver: null, medic: null }));
  const titles = data.attention.map((item) => item.title);
  assert.equal(titles.length, 3);
  assert.equal(titles[0], 'Scout did not finish');
  assert.equal(titles[1], 'Saver did not finish');
  assert.equal(titles[2], 'Medic did not finish');
});

test('buildDashboard: history has 4 series with 2 points in Lagos time', () => {
  const data = buildDashboard(input());
  assert.equal(data.history.series.length, 4);
  for (const series of data.history.series) {
    assert.equal(series.points.length, 2);
  }
  assert.equal(data.history.series[0].points[0].at, 'Round 1, 20:00');
  assert.equal(data.history.series[0].points[1].at, 'Round 2, 20:30');
});

test('buildDashboard: merged and rejected mender results', () => {
  const data = buildDashboard(
    input({
      menders: [
        {
          nightId: '2026-12-22',
          checkedAt: '2026-12-22T20:00:00.000Z',
          openIssues: 5,
          issue: { key: 'S123', rule: 'typescript', severity: 'high', file: 'src/a.ts', line: 3, message: 'fix it' },
          outcome: 'merged',
          reason: 'passed gate',
          pullRequest: 42,
          gate: 'sonar',
          filesChanged: ['src/a.ts'],
          seconds: 10,
        },
        {
          nightId: '2026-12-22',
          checkedAt: '2026-12-22T20:00:00.000Z',
          openIssues: 3,
          issue: null,
          outcome: 'rejected',
          reason: 'failed gate',
          pullRequest: null,
          gate: null,
          filesChanged: [],
          seconds: 5,
        },
      ],
    })
  );

  const fixesTab = data.tabs.find((tab) => tab.key === 'jobs');
  assert.ok(fixesTab);
  const fixesTile = fixesTab!.tiles.find((tile) => tile.key === 'fixes-merged');
  assert.ok(fixesTile);
  assert.equal(fixesTile!.value, 1);

  const fixesPage = data.pages.find((page) => page.key === 'fixes');
  assert.ok(fixesPage);
  assert.equal(fixesPage!.sections[0].rows.length, 1);
  assert.equal(fixesPage!.sections[1].rows.length, 1);
  assert.equal(fixesPage!.sections[2].value, 3);
});

test('buildDashboard: pages and section values', () => {
  const data = buildDashboard(input());
  const keys = data.pages.map((page) => page.key);
  assert.deepEqual(keys, ['projects', 'backup', 'jobs', 'shift', 'fixes']);

  for (const page of data.pages.slice(0, 3)) {
    for (const section of page.sections) {
      assert.equal(section.value, section.rows.length);
    }
  }
});

test('buildDashboard: without shift history series are empty and footer is Single run', () => {
  const data = buildDashboard(input({ shift: undefined }));
  assert.deepEqual(data.history.series, []);
  assert.equal(data.footer.name, 'Single run');
});

test('renderDashboard: no unfilled placeholders', () => {
  const html = renderDashboard(buildDashboard(input()));
  assert.ok(!html.includes('{{'));
});

test('renderDashboard: three font data URIs', () => {
  const html = renderDashboard(buildDashboard(input()));
  let count = 0;
  let index = html.indexOf('data:font/woff2;base64,');
  while (index !== -1) {
    count++;
    index = html.indexOf('data:font/woff2;base64,', index + 1);
  }
  assert.equal(count, 3);
});

test('renderDashboard: no http except svg namespace', () => {
  const html = renderDashboard(buildDashboard(input()));
  for (const match of html.matchAll(/https?:\/\/[^\s"'<>]+/g)) {
    assert.equal(match[0], 'http://www.w3.org/2000/svg');
  }
});

test('renderDashboard: last script element is valid JS', () => {
  const html = renderDashboard(buildDashboard(input()));
  const lastScript = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
  assert.doesNotThrow(() => new Function(lastScript));
});

test('renderDashboard: data script round-trips including a hostile repo path', () => {
  const hostile = "</script><img src=x onerror=alert(1)> $& {{STYLE}}";
  const data = buildDashboard(
    input({
      scout: {
        nightId: '2026-12-22',
        scannedAt: '2026-12-22T20:00:00.000Z',
        repos: [
          {
            path: hostile,
            branch: null,
            detached: false,
            status: { modified: [], deleted: [], untracked: [] },
            ahead: 0,
            behind: 0,
            branches: [],
            stashes: [],
            lastCommitDate: null,
            remotes: [],
            needsSnapshot: false,
          },
        ],
      },
      saver: null,
      medic: null,
      menders: [],
    })
  );

  const html = renderDashboard(data);
  const open = html.indexOf('<script type="application/json" id="data">');
  const close = html.indexOf('</script>', open);
  const body = html.slice(open + '<script type="application/json" id="data">'.length, close);
  const parsed = JSON.parse(body);
  assert.deepEqual(parsed, data);
});
