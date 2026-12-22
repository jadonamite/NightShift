import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import type { StageLog, ShiftRound } from './reporter.ts';
import type { MedicFinding, MedicResult } from './medic.ts';
import type { MenderResult } from './mender.ts';
import { readJson, roundIdOf, type RoundResults } from './stages.ts';

export type LoggedStage = StageLog & { round: number };

export function lagosTime(ms: number): string {
  const date = new Date(ms);
  const hour = (date.getUTCHours() + 1) % 24; // Africa/Lagos is UTC+1
  const minute = date.getUTCMinutes();
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function redactError(e: unknown, apiKey: string): string {
  const msg = e instanceof Error ? e.message : String(e);
  const firstLine = msg.split('\n')[0] ?? '';
  let redacted = firstLine;
  if (apiKey.length > 0) {
    redacted = redacted.split(apiKey).join('[redacted]');
  }
  redacted = redacted.replace(/:\/\/[^\/\s@]+@/g, '://');
  const home = homedir();
  if (home.length > 0) {
    redacted = redacted.split(home).join('~');
  }
  if (redacted.length > 200) {
    redacted = redacted.slice(0, 200);
  }
  return redacted;
}

export class ShiftLog {
  #path: string;

  constructor(path: string) {
    this.#path = path;
    const dir = dirname(path);
    mkdirSync(dir, { recursive: true });
    if (existsSync(path)) {
      const content = readFileSync(path, 'utf8');
      if (content.length > 0 && !content.endsWith('\n')) {
        appendFileSync(path, '\n', 'utf8');
      }
    }
  }

  #allLines(): Record<string, unknown>[] {
    if (!existsSync(this.#path)) {
      return [];
    }
    const content = readFileSync(this.#path, 'utf8');
    const lines = content.trimEnd().split('\n');
    const result: Record<string, unknown>[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      try {
        result.push(JSON.parse(trimmed));
      } catch {
        // skip broken lines
      }
    }
    return result;
  }

  event(event: string, round?: number): void {
    const entry: Record<string, unknown> = {
      at: new Date().toISOString(),
      event,
      pid: process.pid,
    };
    if (round !== undefined) {
      entry.round = round;
    }
    appendFileSync(this.#path, JSON.stringify(entry) + '\n', 'utf8');
  }

  stage(entry: LoggedStage): void {
    appendFileSync(this.#path, JSON.stringify(entry) + '\n', 'utf8');
  }

  stages(): LoggedStage[] {
    const all = this.#allLines();
    return all
      .filter((line): line is Record<string, unknown> & { stage: string } => typeof line.stage === 'string')
      .map((line) => line as unknown as LoggedStage);
  }

  isDone(stage: string, round: number): boolean {
    const all = this.#allLines();
    return all.some(
      (line) =>
        line.stage === stage &&
        line.round === round &&
        (line.status === 'completed' || line.status === 'completed-direct')
    );
  }

  hasOpenRound(): boolean {
    const all = this.#allLines();
    const roundStarts = new Set<number>();
    const roundEnds = new Set<number>();
    for (const line of all) {
      if (line.event === 'round-start' && typeof line.round === 'number') {
        roundStarts.add(line.round);
      } else if (line.event === 'round-end' && typeof line.round === 'number') {
        roundEnds.add(line.round);
      }
    }
    for (const r of roundStarts) {
      if (!roundEnds.has(r)) return true;
    }
    return false;
  }
}

/** Newest readable result per stage. rounds is oldest first; search from the newest. */
export function loadLatest(
  stateDir: string,
  nightId: string,
  rounds: ShiftRound[]
): RoundResults {
  const result: RoundResults = { scout: null, saver: null, medic: null, mender: null };
  for (let i = rounds.length - 1; i >= 0; i--) {
    const round = rounds[i];
    const roundDir = join(stateDir, roundIdOf(nightId, round.round));
    if (result.scout === null) {
      result.scout = readJson(join(roundDir, 'scout.json'));
    }
    if (result.saver === null) {
      result.saver = readJson(join(roundDir, 'saver.json'));
    }
    if (result.medic === null) {
      result.medic = readJson(join(roundDir, 'medic.json'));
    }
    if (result.mender === null) {
      result.mender = readJson(join(roundDir, 'mender.json'));
    }
    if (result.scout !== null && result.saver !== null && result.medic !== null && result.mender !== null) {
      break;
    }
  }
  return result;
}

/** Readable mender.json per round, oldest round first. */
export function loadMenders(
  stateDir: string,
  nightId: string,
  rounds: ShiftRound[]
): MenderResult[] {
  const menders: MenderResult[] = [];
  for (const round of rounds) {
    const roundDir = join(stateDir, roundIdOf(nightId, round.round));
    const mender = readJson<MenderResult>(join(roundDir, 'mender.json'));
    if (mender !== null) {
      menders.push(mender);
    }
  }
  return menders;
}

/** Findings of all rounds, oldest first, key `${flag}|${subject}`, the latest detail wins. */
export function loadFindings(
  stateDir: string,
  nightId: string,
  rounds: ShiftRound[]
): Map<string, MedicFinding> {
  const findings = new Map<string, MedicFinding>();
  for (const round of rounds) {
    const roundDir = join(stateDir, roundIdOf(nightId, round.round));
    const medic = readJson<MedicResult>(join(roundDir, 'medic.json'));
    if (medic?.findings) {
      for (const f of medic.findings) {
        const key = `${f.flag}|${f.subject}`;
        findings.set(key, f);
      }
    }
  }
  return findings;
}

/** medic.json of that round, null for round < 1 or when missing. */
export function medicOfRound(
  stateDir: string,
  nightId: string,
  round: number
): MedicResult | null {
  if (round < 1) return null;
  const roundDir = join(stateDir, roundIdOf(nightId, round));
  return readJson<MedicResult>(join(roundDir, 'medic.json'));
}