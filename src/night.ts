import type { StageContext, RoundResults, Counts } from './stages.ts';
import type { Stage } from './omega.ts';
import type { ShiftRound, ShiftInfo } from './reporter.ts';
import type { MedicFinding } from './medic.ts';
import type { MenderResult, MenderTools } from './mender.ts';
import {
  PROJECTS_ROOT,
  SCRIPTS_DIR,
  BACKUP_REMOTE,
  NVIDIA_API_KEY,
  DRY_RUN,
  STATE_DIR,
  RUNS_DIR,
  REPORTS_DIR,
  NIGHT_ID,
  SHIFT_MS,
  ROUND_MS,
  SONAR_PROJECT,
  MENDER_REPO,
} from './config.ts';
import {
  ShiftLog,
  lagosTime,
  redactError,
  loadLatest,
  loadFindings,
  loadMenders,
  medicOfRound,
} from './shift-log.ts';
import { DurableStages } from './durable.ts';
import { StageRunner, readJson, writeJson } from './stages.ts';
import { runReporter } from './reporter.ts';
import { STAGES, askModel } from './omega.ts';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export interface NightOptions {
  nightId?: string;
  stateDir?: string;
  runsDir?: string;
  reportsDir?: string;
  projectsRoot?: string;
  scriptsDir?: string;
  backupRemote?: string;
  dryRun?: boolean;
  apiKey?: string;
  fetch?: typeof fetch;
  modelRetry?: boolean;
  summarise?: (prompt: string) => Promise<string>;
  shiftMs?: number;
  roundMs?: number;
  recoverStaleAfterMs?: number;
  pollMs?: number;
  maxWaitMs?: number;
  stageFns?: StageContext['stageFns'];
  menderTools?: MenderTools;
  menderRepo?: string;
  sonarProject?: string;
}

interface ResolvedOptions {
  nightId: string;
  stateDir: string;
  runsDir: string;
  reportsDir: string;
  projectsRoot: string;
  scriptsDir: string;
  backupRemote: string;
  dryRun: boolean;
  apiKey?: string;
  fetch?: typeof fetch;
  modelRetry: boolean;
  summarise?: (prompt: string) => Promise<string>;
  shiftMs: number;
  roundMs: number;
  recoverStaleAfterMs: number;
  pollMs: number;
  maxWaitMs: number;
  stageFns: StageContext['stageFns'];
  menderTools?: MenderTools;
  menderRepo: string;
  sonarProject: string;
}

interface ShiftState {
  startedAt: string;
  resumes: number;
  rounds: ShiftRound[];
  finished: boolean;
}

type ShiftStage = 'scout' | 'saver' | 'medic' | 'mender';

class Shift {
  readonly options: ResolvedOptions;
  readonly state: ShiftState;
  readonly log: ShiftLog;
  readonly runner: StageRunner;
  durable: DurableStages | null = null;
  latest: RoundResults;
  findings: Map<string, MedicFinding> = new Map();
  menders: MenderResult[] = [];

  constructor(options: ResolvedOptions, state: ShiftState) {
    this.options = options;
    this.state = state;
    this.log = new ShiftLog(join(options.runsDir, `${options.nightId}.jsonl`));
    this.latest = loadLatest(options.stateDir, options.nightId, state.rounds);
    this.findings = loadFindings(options.stateDir, options.nightId, state.rounds);
    this.menders = loadMenders(options.stateDir, options.nightId, state.rounds);
    this.runner = new StageRunner({
      nightId: options.nightId,
      stateDir: options.stateDir,
      projectsRoot: options.projectsRoot,
      scriptsDir: options.scriptsDir,
      backupRemote: options.backupRemote,
      dryRun: options.dryRun,
      report: () => this.report(),
      stageFns: options.stageFns,
      menderRepo: options.menderRepo,
      sonarProject: options.sonarProject,
      menderTools: options.menderTools,
    });
  }

/** The shift ends its full length after the first log line, also after a restart. */
  private get endMs(): number {
    return Date.parse(this.state.startedAt) + this.options.shiftMs;
  }
  static async open(options: ResolvedOptions, state: ShiftState): Promise<Shift> {
    const shift = new Shift(options, state);
    if (options.apiKey) {
      const stageFns: Record<Stage, () => Promise<Record<string, string | number | boolean>>> = {
        scout: () => shift.runner.run('scout'),
        saver: () => shift.runner.run('saver'),
        medic: () => shift.runner.run('medic'),
        mender: () => shift.runner.run('mender'),
        reporter: () => shift.runner.run('reporter'),
      };
      shift.durable = await DurableStages.open({
        path: join(options.stateDir, options.nightId, 'durable.sqlite'),
        nightId: options.nightId,
        apiKey: options.apiKey,
        fetch: options.fetch,
        modelRetry: options.modelRetry,
        stageFns,
        recoverStaleAfterMs: options.recoverStaleAfterMs,
        pollMs: options.pollMs,
        maxWaitMs: options.maxWaitMs,
      });
    }
    return shift;
  }

  private async report(): Promise<Counts> {
    const now = new Date().toISOString();
    const shiftInfo: ShiftInfo = {
      startedAt: this.state.startedAt,
      endedAt: now,
      resumes: this.state.resumes,
      rounds: this.state.rounds,
    };
    const latestMedic = this.latest.medic ?? null;
    const result = await runReporter(
      {
        nightId: this.options.nightId,
        dryRun: this.options.dryRun,
        reportsDir: this.options.reportsDir,
        generatedAt: now,
        stages: this.log.stages(),
        summarise: this.options.summarise,
        shift: shiftInfo,
      },
      {
        scout: this.latest.scout,
        saver: this.latest.saver,
        medic: latestMedic !== null ? { ...latestMedic, findings: Array.from(this.findings.values()) } : null,
        menders: this.menders,
      },
    );
    return { modelSummary: result.modelSummary, report: 'written' };
  }

  async work(resumed: boolean): Promise<number> {
    const shiftPath = join(this.options.stateDir, this.options.nightId, 'shift.json');

    if (resumed) {
      this.log.event('shift-resume');
      console.log(`shift resumed, ends ${lagosTime(this.endMs)}`);
    } else {
      this.log.event('shift-start');
      this.state.startedAt = new Date().toISOString();
      writeJson(shiftPath, this.state);
      console.log(`shift started, ends ${lagosTime(this.endMs)}`);
    }

    await this.durable?.cancelOtherNights();

    const onlyReport = Date.now() >= this.endMs && this.state.rounds.length > 0 && !this.log.hasOpenRound();

    if (!onlyReport) {
      do {
        await this.round();
      } while (Date.now() < this.endMs);
    }

    this.log.event('shift-end');
    this.runner.startRound(0, null);
    const status = await this.stage('reporter', 0);

    const lastRound = this.state.rounds[this.state.rounds.length - 1];
    const lastFailed = lastRound?.failed ?? [];
    const finished = status !== 'failed';
    const saved = !lastFailed.includes('scout') && !lastFailed.includes('saver');
    this.state.finished = finished;
    writeJson(shiftPath, this.state);

    if (status !== 'failed') {
      console.log(`report: ${this.options.reportsDir}/${this.options.nightId}.html`);
    }

    return finished && saved ? 0 : 1;
  }

  private async round(): Promise<void> {
    const r = this.state.rounds.length + 1;
    const begun = Date.now();

    const previousMedic = medicOfRound(this.options.stateDir, this.options.nightId, r - 1);
    this.runner.startRound(r, previousMedic);

    this.log.event('round-start', r);
    console.log(`round ${r}`);

    const failedStages: string[] = [];

    for (const stageName of ['scout', 'saver', 'medic', 'mender'] as const) {
      if (this.log.isDone(stageName, r) && this.runner.restore(stageName)) {
        console.log(`  ${stageName}: already done`);
      } else {
        const status = await this.stage(stageName, r);
        if (status === 'failed') {
          failedStages.push(stageName);
        }
      }
    }

    this.keep();

    this.state.rounds.push(this.summary(r, begun, failedStages));
    writeJson(join(this.options.stateDir, this.options.nightId, 'shift.json'), this.state);
    this.log.event('round-end', r);

    await this.waitForNext(begun);
  }

  private summary(round: number, begun: number, failed: string[]): ShiftRound {
    const { saver, medic, mender } = this.runner.results;
    const repos = saver?.repos ?? [];
    return {
      round,
      startedAt: new Date(begun).toISOString(),
      finishedAt: new Date().toISOString(),
      files: repos.reduce((sum, repo) => sum + repo.files, 0),
      patches: repos.reduce((sum, repo) => sum + repo.patches, 0),
      snapshotChanged: saver?.committed ?? false,
      findings: medic?.findings.length ?? 0,
      failed,
      fixed: mender?.outcome === 'merged' ? 1 : 0,
    };
  }

  private keep(): void {
    if (this.runner.results.scout) this.latest.scout = this.runner.results.scout;
    if (this.runner.results.saver) this.latest.saver = this.runner.results.saver;
    if (this.runner.results.medic) {
      this.latest.medic = this.runner.results.medic;
      for (const finding of this.runner.results.medic.findings) {
        this.findings.set(`${finding.flag}|${finding.subject}`, finding);
      }
    }
    if (this.runner.results.mender) {
      this.latest.mender = this.runner.results.mender;
      this.menders.push(this.runner.results.mender);
    }
  }

  private async waitForNext(begun: number): Promise<void> {
    const next = begun + this.options.roundMs;
    if (next < this.endMs) {
      console.log(`next round at ${lagosTime(next)}`);
    }
    const waitUntil = Math.min(next, this.endMs);
    const now = Date.now();
    if (waitUntil > now) {
      await setTimeout(waitUntil - now);
    }
  }

  private line(name: string, status: string, counts: Counts | null | undefined, error: string | null): void {
    const countsStr = counts
      ? Object.entries(counts)
          .map(([k, v]) => `${k} ${v}`)
          .join(', ')
      : '';
    const msg = error ? `  ${name}: ${status} · ${error}` : `  ${name}: ${status} · ${countsStr}`;
    console.log(msg);
  }

  private async stage(name: Stage, r: number): Promise<string> {
    const startedAt = new Date().toISOString();
    let runId: string | null = null;

    try {
      runId = await this.durable?.run(name, r, this.options.maxWaitMs) ?? null;
    } catch {
      // model path optional, direct path below still does the work
    }

    let counts: Counts | undefined;
    let status = 'completed';
    let error: string | null = null;

    counts = this.runner.outcome(name);
    if (counts === undefined) {
      try {
        counts = await this.runner.run(name);
        status = 'completed-direct';
      } catch (e) {
        status = 'failed';
        error = redactError(e, this.options.apiKey ?? '');
      }
    }

    const finishedAt = new Date().toISOString();
    this.log.stage({
      stage: name,
      round: r,
      startedAt,
      finishedAt,
      status: status as 'completed' | 'completed-direct' | 'failed',
      durableRunId: runId ?? null,
      counts: counts ?? {},
      error: error ?? undefined,
    });

    this.line(name, status, counts ?? {}, error);

    return status;
  }

  close(): void {
    this.durable?.close();
  }
}

export async function runNight(opts: NightOptions = {}): Promise<number> {
  const options = resolveOptions(opts);
  const shiftPath = join(options.stateDir, options.nightId, 'shift.json');

  const old = readJson<ShiftState>(shiftPath);
  if (old?.finished && existsSync(join(options.reportsDir, `${options.nightId}.html`))) {
    console.log('already finished');
    return 0;
  }

  const state: ShiftState = old
    ? { ...old, finished: false, resumes: old.resumes + 1 }
    : { startedAt: new Date().toISOString(), resumes: 0, rounds: [], finished: false };

  writeJson(shiftPath, state);

  const shift = await Shift.open(options, state);
  try {
    return await shift.work(old !== null);
  } finally {
    shift.close();
  }
}

function resolveOptions(opts: NightOptions): ResolvedOptions {
  const apiKey = opts.apiKey ?? NVIDIA_API_KEY;
  return {
    nightId: opts.nightId ?? NIGHT_ID,
    stateDir: opts.stateDir ?? STATE_DIR,
    runsDir: opts.runsDir ?? RUNS_DIR,
    reportsDir: opts.reportsDir ?? REPORTS_DIR,
    projectsRoot: opts.projectsRoot ?? PROJECTS_ROOT,
    scriptsDir: opts.scriptsDir ?? SCRIPTS_DIR,
    backupRemote: opts.backupRemote ?? BACKUP_REMOTE,
    dryRun: opts.dryRun ?? DRY_RUN,
    apiKey,
    fetch: opts.fetch ?? fetch,
    modelRetry: opts.modelRetry ?? false,
    summarise: opts.summarise ?? (apiKey
      ? (prompt: string) => askModel({ apiKey, prompt, fetch: opts.fetch ?? fetch, modelRetry: opts.modelRetry })
      : undefined),
    shiftMs: opts.shiftMs ?? SHIFT_MS,
    roundMs: opts.roundMs ?? ROUND_MS,
    recoverStaleAfterMs: opts.recoverStaleAfterMs ?? 60_000,
    pollMs: opts.pollMs ?? 2_000,
    maxWaitMs: opts.maxWaitMs ?? 180_000,
    stageFns: opts.stageFns ?? {},
    menderTools: opts.menderTools,
    menderRepo: opts.menderRepo ?? MENDER_REPO,
    sonarProject: opts.sonarProject ?? SONAR_PROJECT,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.on('SIGINT', () => process.exit(130));
  process.on('SIGTERM', () => process.exit(143));
  process.exit(await runNight());
}
