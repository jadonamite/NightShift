import { homedir } from 'node:os';
import { join } from 'node:path';

/** Root under which user projects (and the excluded Scripts dir) live. */
export const PROJECTS_ROOT = process.env.PROJECTS_ROOT ?? join(homedir(), 'Projects');

/** Excluded scripts directory. Never read, listed, stat'd or opened. */
export const SCRIPTS_DIR = join(PROJECTS_ROOT, 'Scripts');

/** Backup remote. Defaults to a local bare repo Saver creates if missing. */
export const BACKUP_REMOTE = process.env.BACKUP_REMOTE ?? join(homedir(), 'NightShiftBackup.git');

/** The Night Shift project directory (where .state, runs, reports live). */
export const PROJECT_DIR = process.env.PROJECT_DIR ?? process.cwd();

/** From env only; never logged. */
export const NVIDIA_API_KEY = process.env.NVIDIA_API_KEY ?? '';

/** When DRY_RUN is '1' the default state/runs/reports live under .state/dry. */
export const DRY_RUN = process.env.DRY_RUN === '1';

const DATA_DIR = DRY_RUN ? join(PROJECT_DIR, '.state', 'dry') : PROJECT_DIR;
export const STATE_DIR = process.env.STATE_DIR ?? (DRY_RUN ? DATA_DIR : join(PROJECT_DIR, '.state'));
export const RUNS_DIR = process.env.RUNS_DIR ?? join(DATA_DIR, 'runs');
export const REPORTS_DIR = process.env.REPORTS_DIR ?? join(DATA_DIR, 'reports');

/** Today's date in Africa/Lagos (UTC+1, no DST), YYYY-MM-DD. */
export function lagosToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export const NIGHT_ID = process.env.NIGHT_ID ?? lagosToday();

/** SonarQube project key that Mender reports quality-gate status against. */
export const SONAR_PROJECT = process.env.SONAR_PROJECT ?? 'jadonamite_NightShift';
/** GitHub repository (owner/name) that Mender opens pull requests against. */
export const MENDER_REPO = process.env.MENDER_REPO ?? 'jadonamite/NightShift';

export const NIM_BASE_URL = process.env.NIM_BASE_URL ?? 'https://integrate.api.nvidia.com/v1';
export const NIM_MODEL =
  process.env.NIM_MODEL ?? 'nvidia/nemotron-3.5-super-vl-120b-a12b';

/** Shift duration in milliseconds. SHIFT_HOURS env (default 6) * 3600000. */
export const SHIFT_MS = (() => {
  const h = Number(process.env.SHIFT_HOURS);
  return Number.isFinite(h) && h > 0 ? h * 3_600_000 : 6 * 3_600_000;
})();

/** Round duration in milliseconds. ROUND_MINUTES env (default 20) * 60000. */
export const ROUND_MS = (() => {
  const m = Number(process.env.ROUND_MINUTES);
  return Number.isFinite(m) && m > 0 ? m * 60_000 : 20 * 60_000;
})();
