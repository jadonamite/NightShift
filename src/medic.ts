import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  statSync,
  writeFileSync,
  mkdirSync,
  existsSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { isScriptsPath } from './safety.ts';

const execFilePromise = promisify(execFile);

export type MedicFlag =
  | 'crash-loop'
  | 'stopped'
  | 'stale-cron'
  | 'failing-cron'
  | 'pm2-unavailable'
  | 'crontab-unavailable';

export interface Pm2Process {
  name: string;
  status: string;
  restarts: number;
  unstableRestarts: number;
  uptimeSince: string | null;
  cwd: string;
}

export interface CronJob {
  schedule: string;
  label: string;
  intervalMinutes: number | null;
  logPath: string | null;
  logMtime: string | null;
  errorLines: number;
}

export interface MedicFinding {
  flag: MedicFlag;
  subject: string;
  detail: string;
}

export interface MedicResult {
  nightId: string;
  checkedAt: string;
  processes: Pm2Process[];
  jobs: CronJob[];
  findings: MedicFinding[];
}

export interface MedicConfig {
  nightId: string;
  stateDir: string;
  scriptsDir: string;
  now?: Date;
  pm2Home?: string;
}

export interface ParsedCronLine {
  schedule: string;
  command: string;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export function isLexicallyUnder(p: string, dir: string): boolean {
  const resolved = resolve(p);
  const resolvedDir = resolve(dir);
  return resolved === resolvedDir || resolved.startsWith(resolvedDir + sep);
}

export function parsePm2(jlistJson: string, scriptsDir: string): Pm2Process[] {
  const lines = jlistJson.split('\n');
  let arr: unknown[] | null = null;
  
  // Try each line that starts with [ in order
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          arr = parsed;
          break;
        }
      } catch {
        // continue to next line
      }
    }
  }
  
  // If no line worked, try from each [ line to end of output
  if (!arr) {
    for (const line of lines) {
      const trimmed = line.trimStart();
      if (trimmed.startsWith('[')) {
        const idx = jlistJson.indexOf(line);
        if (idx !== -1) {
          const fromHere = jlistJson.slice(idx);
          try {
            const parsed = JSON.parse(fromHere);
            if (Array.isArray(parsed)) {
              arr = parsed;
              break;
            }
          } catch {
            // continue
          }
        }
      }
    }
  }
  
  if (!arr) {
    throw new Error('pm2 jlist output not parseable');
  }

  const result: Pm2Process[] = [];
  for (const item of arr) {
    const p = item as Record<string, unknown>;
    const envRaw = p && typeof p === 'object' && 'pm2_env' in p ? p.pm2_env : undefined;
    const envMap = envRaw && typeof envRaw === 'object' ? (envRaw as Record<string, unknown>) : {};
    const rawCwd = envMap.pm_cwd;
    let cwd: string;
    if (typeof rawCwd === 'string' && isLexicallyUnder(rawCwd, scriptsDir)) {
      cwd = '[Scripts]';
    } else {
      cwd = typeof rawCwd === 'string' ? rawCwd : '';
    }
    const rawUptime = envMap.pm_uptime;
    let uptimeSince: string | null = null;
    if (rawUptime !== undefined && rawUptime !== null && typeof rawUptime === 'number') {
      const date = new Date(rawUptime);
      if (!isNaN(date.getTime()) && date.getTime() >= -8640000000000000 && date.getTime() <= 8640000000000000) {
        uptimeSince = date.toISOString();
      }
    }
    result.push({
      name: typeof p.name === 'string' ? p.name : '',
      status: typeof envMap.status === 'string' ? envMap.status : '',
      restarts: typeof envMap.restart_time === 'number' ? envMap.restart_time : 0,
      unstableRestarts: typeof envMap.unstable_restarts === 'number'
        ? envMap.unstable_restarts
        : 0,
      uptimeSince,
      cwd,
    });
  }
  return result;
}

export function flagPm2(
  prev: Pm2Process[] | null,
  now: Pm2Process[],
): MedicFinding[] {
  const prevByName = new Map<string, number>();
  if (prev) {
    for (const p of prev) prevByName.set(p.name, p.restarts);
  }

  const findings: MedicFinding[] = [];
  for (const p of now) {
    let flag: MedicFlag | null = null;
    if (p.status === 'errored' || p.status === 'waiting restart') {
      flag = 'crash-loop';
    } else if (p.status === 'stopped') {
      flag = 'stopped';
    }

    if (prev) {
      const prevRestarts = prevByName.get(p.name);
      if (prevRestarts !== undefined) {
        const growth = Math.max(0, p.restarts - prevRestarts);
        if (growth >= 10) {
          flag = 'crash-loop';
        }
      }
    }

    if (flag) {
      findings.push({
        flag,
        subject: p.name,
        detail: `Status: ${p.status}. Restarted ${p.restarts} time${p.restarts === 1 ? '' : 's'}.`,
      });
    }
  }
  return findings;
}

const MONTH_ALIASES: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const DOW_ALIASES: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

const CRON_SPECIAL_MAP: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
};

function parseValue(token: string, aliases?: Record<string, number>): number | null {
  const n = Number(token);
  if (Number.isFinite(n)) return n;
  if (aliases) {
    const lower = token.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(aliases, lower)) return aliases[lower];
  }
  return null;
}

function expandField(
  expr: string,
  min: number,
  max: number,
  aliases?: Record<string, number>,
): number[] | null {
  const parts = expr.split(',');
  const result = new Set<number>();
  for (const part of parts) {
    if (part === '') return null;
    if (part === '*') {
      for (let v = min; v <= max; v++) result.add(v);
      continue;
    }
    let range = part;
    let step = 1;
    const slash = part.indexOf('/');
    if (slash !== -1) {
      step = Number(part.slice(slash + 1));
      range = part.slice(0, slash);
      if (!Number.isFinite(step) || step < 1) return null;
    }
    let lo: number | null = null;
    let hi: number | null = null;
    if (range === '*') {
      lo = min;
      hi = max;
    } else {
      const dash = range.indexOf('-');
      if (dash !== -1) {
        lo = parseValue(range.slice(0, dash), aliases);
        hi = parseValue(range.slice(dash + 1), aliases);
      } else {
        const v = parseValue(range, aliases);
        lo = v;
        hi = v !== null && slash !== -1 ? max : v; // `5/15` runs from 5 to the maximum
      }
      if (lo === null || hi === null) return null;
    }
    if (lo > hi) return null;
    for (let v = lo; v <= hi; v += step) result.add(v);
  }
  const values = [...result];
  for (const v of values) {
    if (v < min || v > max) return null;
  }
  return values.sort((a, b) => a - b);
}

export function estimateIntervalMinutes(schedule: string): number | null {
  // Handle special cron strings
  if (schedule in CRON_SPECIAL_MAP) {
    return estimateIntervalMinutes(CRON_SPECIAL_MAP[schedule]);
  }
  if (schedule === '@reboot') {
    return null;
  }
  
  const fields = schedule.split(/\s+/);
  if (fields.length !== 5) return null;
  
  // Validate each field matches allowed pattern
  const fieldPattern = /^[0-9*\/,\-A-Za-z]+$/;
  for (const field of fields) {
    if (!fieldPattern.test(field)) return null;
  }
  
  const minute = expandField(fields[0], 0, 59);
  const hour = expandField(fields[1], 0, 23);
  const dom = expandField(fields[2], 1, 31);
  const month = expandField(fields[3], 1, 12, MONTH_ALIASES);
  const dow = expandField(fields[4], 0, 7, DOW_ALIASES);
  if (!minute || !hour || !dom || !month || !dow) return null;

  const minuteSet = new Set(minute);
  const hourSet = new Set(hour);
  const domSet = new Set(dom);
  const monthSet = new Set(month);
  const dowSet = new Set(dow);

  const domRestricted = fields[2] !== '*';
  const dowRestricted = fields[4] !== '*';

  // 2024-01-01 is a Monday. Walk 800 days in UTC.
  const baseDay = Date.UTC(2024, 0, 1);
  const runs: number[] = []; // minutes since baseDay
  for (let i = 0; i < 800; i++) {
    const d = new Date(baseDay + i * 24 * 60 * 60 * 1000);
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    if (!monthSet.has(m)) continue;

    let cronDow = i % 7;
    cronDow = cronDow === 6 ? 0 : cronDow + 1; // Monday=1 ... Sunday=0

    const domMatch = domSet.has(day);
    const dowMatch = dowSet.has(cronDow);
    let dayMatch: boolean;
    if (domRestricted && dowRestricted) {
      dayMatch = domMatch || dowMatch;
    } else {
      dayMatch = (fields[2] === '*' || domMatch) && (fields[4] === '*' || dowMatch);
    }
    if (!dayMatch) continue;

    const base = i * 1440;
    for (const h of hourSet) {
      for (const minute of minuteSet) {
        runs.push(base + h * 60 + minute);
      }
    }
  }

  if (runs.length < 2) return null;
  runs.sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 1; i < runs.length; i++) {
    maxGap = Math.max(maxGap, runs[i] - runs[i - 1]);
  }
  return maxGap;
}

export function parseCrontab(text: string): ParsedCronLine[] {
  const SPECIAL = new Set([
    '@hourly', '@daily', '@midnight', '@weekly', '@monthly', '@yearly', '@annually', '@reboot',
  ]);
  const result: ParsedCronLine[] = [];
  // Env line pattern: optional quotes, valid identifier, optional quotes, whitespace, =
  const envLineRe = /^["']?[A-Za-z_][A-Za-z0-9_]*["']?\s*=/;
  const fieldPattern = /^[0-9*\/,\-A-Za-z]+$/;
  
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (envLineRe.test(line)) continue; // environment line (may hold secrets)

    let schedule: string | null = null;
    let command = '';
    const mSpecial = /^(@\S+)\s*(.*)$/s.exec(line);
    if (mSpecial && SPECIAL.has(mSpecial[1])) {
      schedule = mSpecial[1];
      command = mSpecial[2];
    } else {
      const m = /^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)(\s*.*)$/s.exec(line);
      if (m) {
        const rawSchedule = m[1];
        command = m[2];
        // Validate each field
        const fields = rawSchedule.split(/\s+/);
        if (fields.length === 5 && fields.every(f => fieldPattern.test(f))) {
          // Check if estimateIntervalMinutes returns non-null OR fields are syntactically valid
          const interval = estimateIntervalMinutes(rawSchedule);
          const allFieldsValid = fields.every(f => 
            expandField(f, 0, 59) !== null || 
            expandField(f, 0, 23) !== null || 
            expandField(f, 1, 31) !== null || 
            expandField(f, 1, 12, MONTH_ALIASES) !== null || 
            expandField(f, 0, 7, DOW_ALIASES) !== null
          );
          if (interval !== null || allFieldsValid) {
            // Normalize schedule to single spaces
            schedule = fields.join(' ');
          }
        }
      }
    }
    if (schedule === null || command === '') continue;
    result.push({ schedule, command });
  }
  return result;
}

function stripQuotes(s: string): string {
  s = s.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function labelFromToken(tok: string): string {
  const base = basename(tok);
  if (/^[\w.@-]{1,60}$/.test(base)) return base;
  return 'job';
}

export function cronLabel(command: string): string {
  const tokens = command.split(/\s+/);
  // First word ending in a known script extension.
  for (const tok of tokens) {
    const stripped = stripQuotes(tok);
    if (/\.(sh|js|cjs|mjs|ts|py)$/.test(stripped)) {
      return labelFromToken(stripped);
    }
  }
  // Otherwise the first word that is not an env assignment, not `cd` or its
  // argument, and not `&&`/`;`.
  let skipNext = false;
  for (const tok of tokens) {
    if (tok === '&&' || tok === ';') {
      continue;
    }
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) continue;
    if (tok === 'cd') {
      skipNext = true;
      continue;
    }
    return labelFromToken(stripQuotes(tok));
  }
  return 'job';
}

// Last stdout redirect target: >>, >, 1>>, 1>, &>> (never 2> or 2>&1).
// Descriptor digits belong to the redirect only when they directly precede > and follow whitespace or the start.
const REDIRECT_RE = /(?<![0-9>&])(?:&|(?<=\s|^)1)?>{1,2}(?!&)\s*(?:"([^"]*)"|'([^']*)'|([^\s;)]+))/g;

export function logTargetOf(command: string, home?: string): string | null {
  const h = home ?? homedir();
  let lastTarget: string | null = null;
  for (const match of command.matchAll(REDIRECT_RE)) {
    const file = match[1] ?? match[2] ?? match[3];
    if (file !== undefined) lastTarget = file;
  }
  if (lastTarget === null) return null;

  let target = lastTarget;
  if (target.startsWith('~/')) target = join(h, target.slice(2));
  else if (target.startsWith('$HOME/')) target = join(h, target.slice(6));
  else if (target.startsWith('${HOME}/')) target = join(h, target.slice(8));

  if (target === '/dev/null') return null;
  if (!isAbsolute(target)) return null;
  if (/\$|`|%/.test(target)) return null;
  return target;
}

export function countErrorLines(text: string): number {
  let t = text;
  if (t.endsWith('\n')) t = t.slice(0, -1);
  const lines = t.split('\n');
  const last50 = lines.slice(-50);
  const markers = ['Error', 'Traceback', 'Cannot ', 'failed', 'ENOENT'];
  let count = 0;
  for (const line of last50) {
    for (const m of markers) {
      if (line.includes(m)) {
        count++;
        break;
      }
    }
  }
  return count;
}

function readLastK(filePath: string, k: number): string {
  const fd = openSync(filePath, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - k);
    const length = size - start;
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, start);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function loadPreviousMedic(stateDir: string, nightId: string): MedicResult | null {
  let entries: string[];
  try {
    entries = readdirSync(stateDir);
  } catch {
    return null;
  }
  let bestName: string | null = null;
  let bestPath: string | null = null;
  for (const name of entries) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
    if (!(name < nightId)) continue;
    if (bestName !== null && name <= bestName) continue;
    const cp = join(stateDir, name, 'medic.json');
    let readable = false;
    try {
      readFileSync(cp, 'utf8');
      readable = true;
    } catch {
      /* not readable */
    }
    if (readable) {
      bestName = name;
      bestPath = cp;
    }
  }
  if (!bestPath) return null;
  try {
    return JSON.parse(readFileSync(bestPath, 'utf8')) as MedicResult;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------

export async function runMedic(
  cfg: MedicConfig,
  previous?: MedicResult,
): Promise<MedicResult> {
  const cachePath = join(cfg.stateDir, cfg.nightId, 'medic.json');

  // Cache: return existing parsed result if present.
  try {
    const cached = readFileSync(cachePath, 'utf8');
    return JSON.parse(cached) as MedicResult;
  } catch {
    /* cache miss -> compute */
  }

  const prev = previous ?? loadPreviousMedic(cfg.stateDir, cfg.nightId);
  const now = new Date();
  const referenceNow = cfg.now ?? now;
  const checkedAt = referenceNow.toISOString();

  const processes: Pm2Process[] = [];
  const jobs: CronJob[] = [];
  const findings: MedicFinding[] = [];

  // ---- pm2: only run when a daemon is already alive (never start one) ----
  const pm2Home = cfg.pm2Home ?? process.env.PM2_HOME ?? join(homedir(), '.pm2');
  const pm2PidPath = join(pm2Home, 'pm2.pid');
  let pm2Alive = false;
  try {
    const pidStr = readFileSync(pm2PidPath, 'utf8').trim();
    const pid = Number(pidStr);
    if (Number.isFinite(pid)) {
      try {
        process.kill(pid, 0);
        pm2Alive = true;
      } catch (e) {
        const err = e as NodeJS.ErrnoException;
        if (err.code === 'EPERM') pm2Alive = true;
      }
    }
  } catch {
    /* no pid file -> daemon not running */
  }

  if (pm2Alive) {
    try {
      const { stdout } = await execFilePromise('pm2', ['jlist'], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 50 * 1024 * 1024,
      });
      processes.push(...parsePm2(stdout as string, cfg.scriptsDir));
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      findings.push({
        flag: 'pm2-unavailable',
        subject: 'pm2',
        detail: `pm2 jlist failed (${e.code ?? 'unknown'})`,
      });
    }
  } else {
    findings.push({
      flag: 'pm2-unavailable',
      subject: 'pm2',
      detail: 'pm2 jlist failed (no live daemon)',
    });
  }

  // restart-delta flagging from the previous night
  findings.push(...flagPm2(prev ? prev.processes : null, processes));

  // ---- crontab ----
  let crontabText = '';
  try {
    const { stdout } = await execFilePromise('crontab', ['-l'], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 50 * 1024 * 1024,
    });
    crontabText = stdout as string;
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    findings.push({
      flag: 'crontab-unavailable',
      subject: 'crontab',
      detail: `crontab -l failed (${e.code ?? 'unknown'})`,
    });
  }

  for (const pl of parseCrontab(crontabText)) {
    const label = cronLabel(pl.command);
    const redirectTarget = logTargetOf(pl.command);
    let logPath: string | null = null;
    let logMtime: string | null = null;
    let errorLines = 0;

    if (redirectTarget !== null) {
      const underScripts =
        isLexicallyUnder(redirectTarget, cfg.scriptsDir) ||
        isScriptsPath(redirectTarget, cfg.scriptsDir);
      if (underScripts) {
        logPath = '[Scripts]';
      } else {
        logPath = redirectTarget;
        try {
          const st = statSync(redirectTarget);
          logMtime = st.mtime.toISOString();
          const text = readLastK(redirectTarget, 256 * 1024);
          errorLines = countErrorLines(text);
        } catch {
          // log does not exist or cannot be read: no finding
          logMtime = null;
        }
      }
    }

    const interval = estimateIntervalMinutes(pl.schedule);
    jobs.push({
      schedule: pl.schedule,
      label,
      intervalMinutes: interval,
      logPath,
      logMtime,
      errorLines,
    });

    // stale-cron: log exists, interval known, older than 2 x interval
    if (logMtime !== null && interval !== null) {
      const ageMs = referenceNow.getTime() - new Date(logMtime).getTime();
      if (ageMs > 2 * interval * 60 * 1000) {
        findings.push({
          flag: 'stale-cron',
          subject: label,
          detail: `Its log has not changed for two runs or more (one every ${interval} minutes).`,
        });
      }
    }

    // failing-cron
    if (errorLines > 0) {
      findings.push({
        flag: 'failing-cron',
        subject: label,
        detail: `${errorLines} error line${errorLines === 1 ? '' : 's'} in the last 50 lines of its log.`,
      });
    }
  }

  const result: MedicResult = {
    nightId: cfg.nightId,
    checkedAt,
    processes,
    jobs,
    findings,
  };

  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify(result, null, 2), 'utf8');
  } catch {
    /* cache write failure does not fail the run */
  }

  return result;
}
