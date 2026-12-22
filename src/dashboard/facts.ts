import type { RepoState, BranchInfo } from '../scout.ts';
import type { SaverRepoSummary, SaverSecretFinding } from '../saver.ts';
import type { MenderResult } from '../mender.ts';

// Intl formatters created once at the top
const LAGOS_TZ = 'Africa/Lagos';
const LOCALE = 'en-GB';

const dayMonthFormatter = new Intl.DateTimeFormat(LOCALE, {
  timeZone: LAGOS_TZ,
  day: 'numeric',
  month: 'short',
});

const clockFormatter = new Intl.DateTimeFormat(LOCALE, {
  timeZone: LAGOS_TZ,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const longDayFormatter = new Intl.DateTimeFormat(LOCALE, {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'long',
});

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function isValidDate(date: Date): boolean {
  return date instanceof Date && !Number.isNaN(date.getTime());
}

export function plural(n: number, one: string, many: string): string {
  const formatted = n.toLocaleString(LOCALE);
  return `${formatted} ${n === 1 ? one : many}`;
}

export function changedCount(repo: RepoState): number {
  return (
    repo.status.modified.length +
    repo.status.deleted.length +
    repo.status.untracked.length
  );
}

export function oldestChange(repo: RepoState): Date | null {
  const allFiles = [
    ...repo.status.modified,
    ...repo.status.deleted,
    ...repo.status.untracked,
  ];

  let oldest: Date | null = null;

  for (const file of allFiles) {
    if (file.mtime === null) continue;
    const date = new Date(file.mtime);
    if (!isValidDate(date)) continue;
    if (oldest === null || date < oldest) {
      oldest = date;
    }
  }

  return oldest;
}

export function daysBetween(older: Date, newer: Date): number {
  const diffMs = newer.getTime() - older.getTime();
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  return Math.max(0, days);
}

export function unpushed(repo: RepoState): BranchInfo[] {
  return repo.branches.filter((branch) => branch.noUpstream);
}

export function dayMonth(value: Date | string): string {
  const date = toDate(value);
  if (!isValidDate(date)) return '';
  return dayMonthFormatter.format(date);
}

export function longDay(nightId: string): string {
  // nightId format: 'YYYY-MM-DD' (UTC)
  const [year, month, day] = nightId.split('-').map(Number);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return '';
  }
  // Create date in UTC
  const date = new Date(Date.UTC(year, month - 1, day));
  if (!isValidDate(date)) return '';
  return longDayFormatter.format(date);
}

/** Files that may hold a secret, each file once. */
export function secretFiles(repo: SaverRepoSummary): SaverSecretFinding[] {
  const byPath = new Map(repo.secretsRemoved.map((finding) => [finding.path, finding]));
  return [...byPath.values()];
}

export function clock(value: Date | string): string {
  const date = toDate(value);
  if (!isValidDate(date)) return '';
  return clockFormatter.format(date);
}

export function sum<T>(items: readonly T[], value: (item: T) => number): number {
  let total = 0;
  for (const item of items) {
    total += value(item);
  }
  return total;
}

export function fixRow(result: MenderResult): { name: string; meta: string } {
  let name: string;
  if (result.issue !== null) {
    name = `${result.issue.rule} in ${result.issue.file}`;
  } else {
    name = 'Unknown issue';
  }

  let meta = result.reason;
  if (result.pullRequest !== null) {
    meta += `, pull request ${result.pullRequest}`;
  }

  return { name, meta };
}