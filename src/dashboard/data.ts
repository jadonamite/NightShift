import type {
  DashboardData,
  HeroFigure,
  AttentionItem,
  HistorySeries,
} from './types.ts';
import type { ScoutResult, RepoState } from '../scout.ts';
import type { SaverResult, SaverRepoSummary } from '../saver.ts';
import type { MedicResult, MedicFinding } from '../medic.ts';
import type { MenderResult } from '../mender.ts';
import type { ShiftInfo, ShiftRound } from '../reporter.ts';
import {
  plural,
  changedCount,
  oldestChange,
  daysBetween,
  secretFiles,
  dayMonth,
  longDay,
  clock,
  sum,
} from './facts.ts';
import { buildTabs } from './tiles.ts';
import { buildPages } from './pages.ts';

export interface DashboardInput {
  nightId: string;
  generatedAt: string;
  dryRun: boolean;
  summary: string;
  scout: ScoutResult | null;
  saver: SaverResult | null;
  medic: MedicResult | null;
  menders: MenderResult[];
  shift?: ShiftInfo;
}

export function buildDashboard(input: DashboardInput): DashboardData {
  const now = new Date(input.generatedAt);
  const heroFigures = hero(input);
  const gaugeValue = gauge(input.scout, input.saver);
  const tabs = buildTabs(input.scout, input.saver, input.medic, input.menders);
  const attentionItems = attention(input, now);
  const historyValue = history(input.shift);
  const pages = buildPages(
    {
      scout: input.scout,
      saver: input.saver,
      medic: input.medic,
      menders: input.menders,
      shift: input.shift,
    },
    now
  );
  const footer = footerBlock(input.shift, now);

  return {
    product: 'Lantern',
    tagline: 'watches while you sleep',
    greeting: 'Good morning',
    level: 'Shift',
    name: longDay(input.nightId),
    dryRun: input.dryRun,
    summary: input.summary,
    hero: heroFigures,
    gauge: gaugeValue,
    tabs,
    attention: attentionItems,
    history: historyValue,
    pages,
    footer,
  };
}

function hero(input: DashboardInput): HeroFigure[] {
  const repos = input.scout?.repos ?? [];
  const changedRepos = repos.filter((repo) => changedCount(repo) > 0);
  const changedCountSum = sum(repos, (repo) => changedCount(repo));

  const saverRepos = input.saver?.repos ?? [];
  const savedRepos = saverRepos.filter((repo) => repo.files + repo.patches > 0);
  const filesPlusPatchesSum = sum(savedRepos, (repo) => repo.files + repo.patches);

  const secretsRemovedSum = sum(saverRepos, (repo) => secretFiles(repo).length);
  const skippedSum = sum(saverRepos, (repo) => repo.skipped.length);

  return [
    {
      key: 'unfinished',
      label: 'Unfinished',
      sub: 'files not yet committed',
      delta: `in ${changedRepos.length} of ${repos.length} projects`,
      value: changedCountSum,
    },
    {
      key: 'saved',
      label: 'Saved',
      sub: 'copies in the backup',
      delta: `from ${plural(savedRepos.length, 'project', 'projects')}`,
      value: filesPlusPatchesSum,
    },
    {
      key: 'held',
      label: 'Held back',
      sub: 'files kept out of the backup',
      delta: `${plural(secretsRemovedSum, 'file', 'files')} with possible secrets`,
      value: skippedSum,
    },
  ];
}

function gauge(
  scout: ScoutResult | null,
  saver: SaverResult | null
): { pct: number; label: string } {
  const needingSnapshot = scout?.repos.filter((repo) => repo.needsSnapshot === true) ?? [];
  if (needingSnapshot.length === 0) {
    return { pct: 100, label: 'of unfinished work saved' };
  }
  if (saver === null) {
    return { pct: 0, label: 'of unfinished work saved' };
  }

  const saverByPath = new Map<string, SaverRepoSummary>();
  for (const repo of saver.repos) {
    saverByPath.set(repo.path, repo);
  }

  const sharing = needingSnapshot.filter((repo) => {
    const saverRepo = saverByPath.get(repo.path);
    return saverRepo !== undefined && saverRepo.files + saverRepo.patches > 0;
  });

  const pct = Math.floor((sharing.length / needingSnapshot.length) * 100);
  return { pct, label: 'of unfinished work saved' };
}

function attention(input: DashboardInput, now: Date): AttentionItem[] {
  const items: AttentionItem[] = [];

  // (a) per saver repo with secretsRemoved
  for (const repo of input.saver?.repos ?? []) {
    const files = secretFiles(repo).length;
    if (files > 0) {
      items.push({
        title: `${plural(files, 'file', 'files')} in ${repo.path} may hold secrets`,
        why: 'Kept out of the backup.',
        tag: 'Check',
      });
    }
  }

  // (b) medic findings by a Record
  const byFlag = new Map<string, MedicFinding[]>();
  for (const finding of input.medic?.findings ?? []) {
    const bucket = byFlag.get(finding.flag) ?? [];
    bucket.push(finding);
    byFlag.set(finding.flag, bucket);
  }
  const flagOrder = ['failing-cron', 'crash-loop', 'stopped'];
  for (const flag of flagOrder) {
    for (const finding of byFlag.get(flag) ?? []) {
      items.push({
        title: `${finding.subject} ${flagDetailTitle(flag)}`,
        why: finding.detail,
        tag: 'Job',
      });
    }
  }

  // (c) saver not null, not pushed, not dryRun, reposSaved > 0
  if (
    input.saver !== null &&
    !input.saver.pushed &&
    !input.dryRun &&
    input.saver.reposSaved > 0
  ) {
    items.push({
      title: 'The backup was not uploaded',
      why: 'It is saved on this computer only.',
      tag: 'Backup',
    });
  }

  // (d) for each of Scout, Saver, Medic whose result is null
  if (input.scout === null) {
    items.push({
      title: 'Scout did not finish',
      why: 'See the run log.',
      tag: 'Shift',
    });
  }
  if (input.saver === null) {
    items.push({
      title: 'Saver did not finish',
      why: 'See the run log.',
      tag: 'Shift',
    });
  }
  if (input.medic === null) {
    items.push({
      title: 'Medic did not finish',
      why: 'See the run log.',
      tag: 'Shift',
    });
  }

  // (e) the 5 repos with the oldest oldestChange(repo), only when daysBetween > 14
  const reposWithOldest = (input.scout?.repos ?? [])
    .map((repo) => ({ repo, oldest: oldestChange(repo) }))
    .filter((entry): entry is { repo: RepoState; oldest: Date } => entry.oldest !== null)
    .sort((a, b) => a.oldest.getTime() - b.oldest.getTime())
    .slice(0, 5);
  for (const entry of reposWithOldest) {
    const days = daysBetween(entry.oldest, now);
    if (days > 14) {
      items.push({
        title: `${entry.repo.path} has old unsaved work`,
        why: `Oldest change is ${days} days old.`,
        tag: 'Commit',
      });
    }
  }

  return items;
}

function flagDetailTitle(flag: string): string {
  if (flag === 'failing-cron') return 'is failing';
  if (flag === 'crash-loop') return 'keeps crashing';
  if (flag === 'stopped') return 'has stopped';
  return flag;
}

function history(shift: ShiftInfo | undefined): {
  title: string;
  series: HistorySeries[];
  empty: string;
} {
  const title = 'Through the night';
  const empty = 'The first full round will show here.';
  if (!shift) {
    return { title, series: [], empty };
  }

  const table: { key: string; label: string; round: (round: ShiftRound) => number }[] = [
    { key: 'files', label: 'Files saved', round: (round) => round.files },
    { key: 'patches', label: 'Patches', round: (round) => round.patches },
    { key: 'findings', label: 'Job warnings', round: (round) => round.findings },
    { key: 'fixed', label: 'Fixes merged', round: (round) => round.fixed },
  ];

  const series: HistorySeries[] = table.map((row) => ({
    key: row.key,
    label: row.label,
    points: shift.rounds.map((round) => ({
      at: `Round ${round.round}, ${clock(round.startedAt)}`,
      n: row.round(round),
    })),
  }));

  return { title, series, empty };
}

function footerBlock(shift: ShiftInfo | undefined, now: Date): {
  name: string;
  line: string;
} {
  if (shift) {
    return {
      name: 'Shift finished',
      line: `${clock(shift.startedAt)} to ${clock(shift.endedAt)}, ${plural(shift.rounds.length, 'round', 'rounds')}`,
    };
  }
  return {
    name: 'Single run',
    line: `${dayMonth(now)}, ${clock(now)}`,
  };
}
