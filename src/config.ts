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

export const STATE_DIR = process.env.STATE_DIR ?? join(PROJECT_DIR, '.state');
export const RUNS_DIR = process.env.RUNS_DIR ?? join(PROJECT_DIR, 'runs');
export const REPORTS_DIR = process.env.REPORTS_DIR ?? join(PROJECT_DIR, 'reports');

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

export const NIM_BASE_URL = process.env.NIM_BASE_URL ?? 'https://integrate.api.nvidia.com/v1';
export const NIM_MODEL =
  process.env.NIM_MODEL ?? 'nvidia/nemotron-3.5-super-vl-120b-a12b';
/** From env only; never logged. */
export const NVIDIA_API_KEY = process.env.NVIDIA_API_KEY ?? '';

export const DRY_RUN = process.env.DRY_RUN === '1';
