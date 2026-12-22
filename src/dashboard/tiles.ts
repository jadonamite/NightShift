import type { ScoutResult } from '../scout.ts';
import type { SaverResult, SaverRepoSummary } from '../saver.ts';
import type { MedicResult } from '../medic.ts';
import type { MenderResult } from '../mender.ts';
import type { DashboardData, Tile } from './types.ts';
import {
  plural,
  changedCount,
  oldestChange,
  unpushed,
  dayMonth,
  sum,
  fixRow,
  secretFiles,
} from './facts.ts';

function rank(items: { name: string; value: number }[]): { name: string; value: number }[] {
  return items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value).slice(0, 6);
}

function list(label: string, rows: { name: string; meta: string }[]): { label: string; total: number; rows: { name: string; meta: string }[] } {
  return { label, total: rows.length, rows };
}

function tile(
  base: { key: string; label: string; value: number; unit: string; icon: string; glass?: boolean; alert?: boolean },
  note: string,
  breakdown: { name: string; value: number; of?: number }[],
  lists: { label: string; total: number; rows: { name: string; meta: string }[] }[]
): Tile {
  return {
    ...base,
    detail: {
      title: base.label,
      big: base.value.toLocaleString('en-GB'),
      note,
      breakdownLabel: 'By project',
      breakdown,
      lists,
    },
  };
}

function projectsTab(scout: ScoutResult | null): Tile[] {
  const repos = scout?.repos ?? [];
  const changedRepos = repos.filter((r) => changedCount(r) > 0);
  const changedBreakdown = rank(changedRepos.map((r) => ({ name: r.path, value: changedCount(r) })));
  const changedLists = list(
    'Projects',
    changedRepos
      .sort((a, b) => changedCount(b) - changedCount(a))
      .map((r) => {
        const oldest = oldestChange(r);
        const meta = plural(changedCount(r), 'file', 'files') + (oldest ? `, oldest ${dayMonth(oldest)}` : '');
        return { name: r.path, meta };
      })
  );

  const unpushedBranches = repos.flatMap((r) => unpushed(r).map((b) => ({ repo: r, branch: b })));
  const unpushedBreakdown = rank(
    repos
      .filter((r) => unpushed(r).length > 0)
      .map((r) => ({ name: r.path, value: unpushed(r).length }))
  );
  const unpushedLists = list(
    'Branches',
    unpushedBranches.map(({ repo, branch }) => ({
      name: `${repo.path} · ${branch.name}`,
      meta: branch.lastCommitDate ? `last commit ${dayMonth(branch.lastCommitDate)}` : 'no commit date',
    }))
  );

  const stashEntries = repos.flatMap((r) => r.stashes.map((s) => ({ repo: r, stash: s })));
  const stashBreakdown = rank(
    repos
      .filter((r) => r.stashes.length > 0)
      .map((r) => ({ name: r.path, value: r.stashes.length }))
  );
  const stashLists = list(
    'Stashes',
    stashEntries.map(({ repo, stash }) => ({
      name: `${repo.path} · ${stash.subject}`,
      meta: stash.date ? dayMonth(stash.date) : '',
    }))
  );

  return [
    tile(
      { key: 'changed-files', label: 'Changed files', value: sum(repos, changedCount), unit: 'files', icon: 'file' },
      'Files that are changed but not committed yet.',
      changedBreakdown,
      [changedLists]
    ),
    tile(
      { key: 'never-pushed', label: 'Never pushed', value: unpushedBranches.length, unit: 'branches', icon: 'branch', glass: true },
      'Branches that only exist on this computer.',
      unpushedBreakdown,
      [unpushedLists]
    ),
    tile(
      { key: 'stashes', label: 'Stashes', value: stashEntries.length, unit: 'set aside', icon: 'stack' },
      'Changes that were put aside and may be forgotten.',
      stashBreakdown,
      [stashLists]
    ),
  ];
}

function backupTab(saver: SaverResult | null): Tile[] {
  const saved: SaverRepoSummary[] = saver?.repos ?? [];
  const filesBreakdown = rank(saved.map((r) => ({ name: r.path, value: r.files })));
  const filesLists = list(
    'Projects',
    saved
      .filter((r) => r.files > 0)
      .sort((a, b) => b.files - a.files)
      .map((r) => ({ name: r.path, meta: plural(r.files, 'file', 'files') }))
  );

  const patchesBreakdown = rank(saved.map((r) => ({ name: r.path, value: r.patches })));
  const patchesLists = list(
    'Projects',
    saved
      .filter((r) => r.patches > 0)
      .sort((a, b) => b.patches - a.patches)
      .map((r) => ({ name: r.path, meta: plural(r.patches, 'patch', 'patches') }))
  );

  const secretEntries = saved.flatMap((r) =>
    secretFiles(r).map((s) => ({ repo: r, secret: s }))
  );
  const secretsBreakdown = rank(
    saved.map((r) => ({ name: r.path, value: secretFiles(r).length }))
  );
  const secretsLists = list(
    'Files',
    secretEntries.map(({ repo, secret }) => ({
      name: `${repo.path} · ${secret.path}`,
      meta: secret.ruleId,
    }))
  );

  return [
    tile(
      { key: 'files-saved', label: 'Files saved', value: sum(saved, (r) => r.files), unit: 'files', icon: 'archive' },
      'Changed files that were copied into the backup.',
      filesBreakdown,
      [filesLists]
    ),
    tile(
      { key: 'patches-saved', label: 'Patches saved', value: sum(saved, (r) => r.patches), unit: 'patches', icon: 'patch', glass: true },
      'Commits and stashes that were not pushed anywhere, saved as patches.',
      patchesBreakdown,
      [patchesLists]
    ),
    tile(
      { key: 'secrets-kept-out', label: 'Secrets kept out', value: secretEntries.length, unit: 'files', icon: 'shield', alert: secretEntries.length > 0 },
      'Files that may hold a password or key. They are not in the backup.',
      secretsBreakdown,
      [secretsLists]
    ),
  ];
}

function jobsTab(medic: MedicResult | null, menders: MenderResult[]): Tile[] {
  const processes = medic?.processes ?? [];
  const cronJobs = medic?.jobs ?? [];
  const findings = medic?.findings ?? [];

  const runningLists = list(
    'Running',
    processes.map((p) => ({
      name: p.name,
      meta: `${p.status}, ${plural(p.restarts, 'restart', 'restarts')}`,
    }))
  );
  const scheduledLists = list(
    'Scheduled',
    cronJobs.map((j) => ({
      name: j.label,
      meta: j.schedule,
    }))
  );

  const mergedMenders = menders.filter((m) => m.outcome === 'merged');
  const thrownMenders = menders.filter((m) => m.outcome === 'rejected' || m.outcome === 'no-change');
  const mergedLists = list('Merged', mergedMenders.map(fixRow));
  const thrownLists = list('Thrown away', thrownMenders.map(fixRow));

  return [
    tile(
      { key: 'jobs-checked', label: 'Jobs checked', value: processes.length + cronJobs.length, unit: 'jobs', icon: 'heartbeat' },
      'Background programs and scheduled jobs on this computer.',
      [],
      [runningLists, scheduledLists]
    ),
    tile(
      { key: 'need-a-look', label: 'Need a look', value: findings.length, unit: 'jobs', icon: 'warning', glass: true, alert: findings.length > 0 },
      'Medic only reports. It never restarts anything.',
      [],
      [list('Jobs', findings.map((f) => ({ name: f.subject, meta: f.detail })))]
    ),
    tile(
      { key: 'fixes-merged', label: 'Fixes merged', value: mergedMenders.length, unit: 'fixes', icon: 'wrench' },
      'Written by Tirion, kept only after SonarQube passed them.',
      [],
      [mergedLists, thrownLists]
    ),
  ];
}

export function buildTabs(
  scout: ScoutResult | null,
  saver: SaverResult | null,
  medic: MedicResult | null,
  menders: MenderResult[]
): DashboardData['tabs'] {
  return [
    { key: 'projects', label: 'Projects', tiles: projectsTab(scout) },
    { key: 'backup', label: 'Backup', tiles: backupTab(saver) },
    { key: 'jobs', label: 'Jobs', tiles: jobsTab(medic, menders) },
  ];
}