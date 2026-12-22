import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import type { Stage } from './omega.ts';
import { runScout } from './scout.ts';
import { runSaver } from './saver.ts';
import { runMedic } from './medic.ts';
import { runMender } from './mender.ts';
import type { ScoutResult } from './scout.ts';
import type { SaverResult } from './saver.ts';
import type { MedicResult } from './medic.ts';
import type { MenderResult, MenderTools } from './mender.ts';
import { realTools } from './mender.ts';

// Type definitions from the spec
export type Counts = Record<string, number | string | boolean>;
export interface RoundResults { scout: ScoutResult | null; saver: SaverResult | null; medic: MedicResult | null; mender: MenderResult | null }
export interface StageContext {
  nightId: string;
  stateDir: string;
  projectsRoot: string;
  scriptsDir: string;
  backupRemote: string;
  dryRun: boolean;
  report: () => Promise<Counts>;
  stageFns?: Partial<Record<Stage, (round: number) => Promise<Counts>>>;
  menderRepo?: string;
  sonarProject?: string;
  menderTools?: MenderTools;
}

export function roundIdOf(nightId: string, round: number): string {
  return `${nightId}/round-${String(round).padStart(2, '0')}`;
}

export function readJson<T>(path: string): T | null {
  try {
    const content = readFileSync(path, 'utf8');
    return JSON.parse(content) as T;
  } catch {
    return null;
  }
}

export function writeJson(path: string, data: unknown): void {
  const dir = join(path, '..');
  mkdirSync(dir, { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  renameSync(tmp, path);
}

export class StageRunner {
  round = 0;
  results: RoundResults = { scout: null, saver: null, medic: null, mender: null };
  previousMedic: MedicResult | null = null;
  private memo = new Map<Stage, Promise<Counts>>();
  private done = new Map<Stage, Counts>();

  constructor(private readonly ctx: StageContext) {}

  startRound(round: number, previousMedic: MedicResult | null): void {
    this.round = round;
    this.results = { scout: null, saver: null, medic: null, mender: null };
    this.previousMedic = previousMedic;
    this.memo.clear();
    this.done.clear();
  }

  outcome(stage: Stage): Counts | undefined {
    return this.done.get(stage);
  }

  /** Shared by the model's tool call and the direct path: runs a stage at most once per round. */
  async run(stage: Stage): Promise<Counts> {
    const running = this.memo.get(stage);
    if (running) return running;

    const p = this.execute(stage).then(
      (c) => {
        this.done.set(stage, c);
        return c;
      },
      (e) => {
        this.memo.delete(stage);
        throw e;
      }
    );
    this.memo.set(stage, p);
    return p;
  }

  /** Load a stage finished before an interruption. Returns false when its file is missing or broken. */
  restore(stage: 'scout' | 'saver' | 'medic' | 'mender'): boolean {
    const roundId = roundIdOf(this.ctx.nightId, this.round);
    const path = join(this.ctx.stateDir, roundId, `${stage}.json`);
    const data = readJson<ScoutResult | SaverResult | MedicResult>(path);
    if (!data) return false;

    if (stage === 'scout') this.results.scout = data as ScoutResult;
    else if (stage === 'saver') this.results.saver = data as SaverResult;
    else if (stage === 'medic') this.results.medic = data as MedicResult;
    else this.results.mender = data as unknown as MenderResult;

    return true;
  }

  private async execute(stage: Stage): Promise<Counts> {
    const roundId = roundIdOf(this.ctx.nightId, this.round);
    const { projectsRoot, backupRemote, stateDir, scriptsDir, dryRun, nightId, menderRepo, sonarProject, menderTools } = this.ctx;

    // Injected stage functions (for tests)
    const injected = this.ctx.stageFns?.[stage];
    if (injected) {
      const counts = await injected(this.round);
      if (stage !== 'reporter') this.restore(stage);
      return counts;
    }

    switch (stage) {
      case 'scout': {
        const scoutResult = await runScout({
          nightId: roundId,
          scannedAt: new Date().toISOString(),
          projectsRoot,
        });
        this.results.scout = scoutResult;
        const outPath = join(stateDir, roundId, 'scout.json');
        if (!existsSync(outPath)) {
          writeJson(outPath, scoutResult);
        }
        const dirty = scoutResult.repos.filter(
          (r) => r.status.modified.length > 0 || r.status.deleted.length > 0 || r.status.untracked.length > 0
        ).length;
        return { repos: scoutResult.repos.length, dirty, needsSnapshot: scoutResult.repos.filter((r) => r.needsSnapshot).length };
      }
      case 'saver': {
        if (!this.results.scout) throw new Error('scout did not finish');
        const saverResult = await runSaver(
          { backupRemote, stateDir, nightId, dryRun, projectsRoot },
          this.results.scout
        );
        this.results.saver = saverResult;
        writeJson(join(stateDir, roundId, 'saver.json'), saverResult);
        const files = saverResult.repos.reduce((sum, r) => sum + r.files, 0);
        const patches = saverResult.repos.reduce((sum, r) => sum + r.patches, 0);
        return { reposSaved: saverResult.reposSaved, files, patches, secretsRemoved: saverResult.secretsRemoved, committed: saverResult.committed, pushed: saverResult.pushed };
      }
      case 'medic': {
        const medicResult = await runMedic({ nightId: roundId, stateDir, scriptsDir }, this.previousMedic ?? undefined);
        this.results.medic = medicResult;
        return { processes: medicResult.processes.length, jobs: medicResult.jobs.length, findings: medicResult.findings.length };
      }
      case 'mender': {
        const menderResult = await runMender({
          roundId,
          stateDir,
          repo: menderRepo ?? '',
          projectKey: sonarProject ?? '',
          dryRun,
          tools: menderTools ?? realTools(),
        });
        this.results.mender = menderResult;
        const issue = menderResult.issue;
        return {
          openIssues: menderResult.openIssues,
          outcome: menderResult.outcome,
          rule: issue?.rule ?? 'none',
          pullRequest: menderResult.pullRequest ?? 0,
        };
      }
      case 'reporter': {
        return this.ctx.report();
      }
    }
  }
}
