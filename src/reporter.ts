import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ScoutResult } from './scout.ts';
import type { SaverResult } from './saver.ts';
import type { MedicResult } from './medic.ts';
import type { MenderResult } from './mender.ts';
import { buildDashboard } from './dashboard/data.ts';
import { renderDashboard } from './dashboard/render.ts';

export interface ShiftRound {
  round: number;
  startedAt: string;
  finishedAt: string;
  files: number;
  patches: number;
  snapshotChanged: boolean;
  findings: number;
  failed: string[];
  fixed: number;
}

export interface ShiftInfo {
  startedAt: string;
  endedAt: string;
  resumes: number;
  rounds: ShiftRound[];
}

export interface StageLog {
  stage: string;
  startedAt: string;
  finishedAt: string;
  status: 'completed' | 'completed-direct' | 'failed';
  durableRunId: string | null;
  counts: Record<string, number | string | boolean>;
  error?: string;
}

/**
 * JSON-safe facts with ONLY repo names, numbers, finding flags and finding subjects.
 * No file names, branch names, stash subjects or refs, remotes, commands, finding details or log text.
 */
export function buildSummaryFacts(
  scout: ScoutResult | null,
  saver: SaverResult | null,
  medic: MedicResult | null,
  generatedAt?: string,
  menders: MenderResult[] = [],
): Record<string, unknown> {
  const now = generatedAt ? new Date(generatedAt) : new Date();
  const facts: Record<string, unknown> = {};

  const notFinished: string[] = [];
  if (!scout) notFinished.push('scout');
  if (!saver) notFinished.push('saver');
  if (!medic) notFinished.push('medic');
  facts.notFinished = notFinished;

  if (scout) {
    const repos = scout.repos ?? [];
    let dirty = 0;
    let needsSnapshot = 0;
    let localOnlyRepos = 0;
    let localOnlyBranches = 0;
    let aheadBranches = 0;
    let stashes = 0;
    const dirtyRepos: Array<{
      repo: string;
      modified: number;
      deleted: number;
      untracked: number;
      oldestChangeDays: number | null;
    }> = [];

    for (const r of repos) {
      const st = r.status;
      const d = st.modified.length + st.deleted.length + st.untracked.length;
      if (d > 0) {
        dirty++;
        dirtyRepos.push({
          repo: r.path,
          modified: st.modified.length,
          deleted: st.deleted.length,
          untracked: st.untracked.length,
          oldestChangeDays: oldestChangeDays(r, now),
        });
      }
      if (r.needsSnapshot) needsSnapshot++;
      if (r.branches?.some((b) => b.noUpstream)) localOnlyRepos++;
      for (const b of r.branches ?? []) {
        if (b.noUpstream) localOnlyBranches++;
        else if (b.ahead > 0) aheadBranches++;
      }
      stashes += r.stashes?.length ?? 0;
    }

    dirtyRepos.sort((a, b) => (b.modified + b.deleted + b.untracked) - (a.modified + a.deleted + a.untracked));
    const topRepos = dirtyRepos.slice(0, 8);

    facts.scout = {
      repos: repos.length,
      dirty,
      needsSnapshot,
      topRepos,
      reposWithLocalOnlyBranches: localOnlyRepos,
      localOnlyBranches,
      aheadBranches,
      stashes,
    };
  }

  if (saver) {
    let reposSaved = 0;
    let files = 0;
    let patches = 0;
    let secretsRemoved = 0;
    let skippedSecrets = 0;
    const skippedByReason: Record<string, number> = {};
    for (const r of saver.repos ?? []) {
      reposSaved++;
      files += r.files;
      patches += r.patches;
      secretsRemoved += r.secretsRemoved?.length ?? 0;
      for (const sk of r.skipped ?? []) {
        if (sk.reason.startsWith('secret')) {
          skippedSecrets++;
        } else {
          skippedByReason[sk.reason] = (skippedByReason[sk.reason] ?? 0) + 1;
        }
      }
    }
    facts.saver = {
      reposSaved,
      files,
      patches,
      secretsRemoved,
      skippedSecrets,
      skippedByReason,
      pushed: saver.pushed,
      dryRun: saver.dryRun,
    };
  }

  if (medic) {
    facts.medic = {
      processes: medic.processes?.length ?? 0,
      jobs: medic.jobs?.length ?? 0,
      findings: (medic.findings ?? []).map((f) => ({ flag: f.flag, subject: f.subject })),
    };
  }

  if (menders.length > 0) {
    const merged = menders.filter((m) => m.outcome === 'merged').length;
    const thrownAway = menders.filter((m) => m.outcome === 'rejected').length;
    facts.codeFixes = { merged, thrownAway };
  }

  return facts;
}

function oldestDate(dates: (string | null)[]): Date | null {
  let oldest: Date | null = null;
  for (const d of dates) {
    if (!d) continue;
    const parsed = new Date(d);
    if (Number.isNaN(parsed.getTime())) continue;
    if (oldest === null || parsed.getTime() < oldest.getTime()) oldest = parsed;
  }
  return oldest;
}


function oldestChangeDays(r: ScoutResult['repos'][number], now: Date): number | null {
  const files = [...(r.status.modified ?? []), ...(r.status.deleted ?? []), ...(r.status.untracked ?? [])];
  const oldest = oldestDate(files.map((f) => f.mtime));
  if (oldest === null) return null;
  const diff = now.getTime() - oldest.getTime();
  return Math.floor(diff / 86400000);
}

/** 2 to 4 plain sentences. */
export function fallbackSummary(facts: Record<string, unknown>): string {
  const lines: string[] = [];

  const notFinished = (facts.notFinished as string[] | undefined) ?? [];
  for (const name of notFinished) {
    lines.push(`${capitalize(name)} did not finish.`);
  }

  const medic = facts.medic as
    | { findings: Array<{ flag: string; subject: string }> }
    | undefined;
  const findings = medic?.findings;
  if (findings?.length) {
    const subjects = findings.map((f) => f.subject).join(', ');
    lines.push(
      `Medic flagged ${findings.length} finding${findings.length === 1 ? '' : 's'} needing attention: ${subjects}.`,
    );
  }

  const saver = facts.saver as
    | { files: number; patches: number; reposSaved: number; dryRun: boolean; pushed: boolean }
    | undefined;
  if (saver) {
    if (!saver.dryRun && saver.pushed === false) {
      lines.push('The snapshot was not pushed; it is only partly complete.');
    } else {
      const verb = saver.dryRun ? 'would save' : 'saved';
      lines.push(
        `Saver ${verb} ${saver.files} file${saver.files === 1 ? '' : 's'} and ${saver.patches} patch${
          saver.patches === 1 ? '' : 'es'
        } across ${saver.reposSaved} repo${saver.reposSaved === 1 ? '' : 's'}.`,
      );
    }
  }

  const codeFixes = facts.codeFixes as { merged: number; thrownAway: number } | undefined;
  if (codeFixes && codeFixes.merged > 0) {
    if (codeFixes.merged === 1) {
      lines.push('1 code fix was merged after SonarQube passed it.');
    } else {
      lines.push(`${codeFixes.merged} code fixes were merged after SonarQube passed them.`);
    }
    lines.push(`Scout scanned ${(facts.scout as { repos: number; dirty: number }).repos} project${(facts.scout as { repos: number; dirty: number }).repos === 1 ? '' : 's'} and found unfinished work in ${(facts.scout as { repos: number; dirty: number }).dirty}.`);
  }

  if (lines.length === 0) {
    lines.push('The shift finished without results.');
  }

  while (lines.length > 4) lines.pop();
  return lines.join(' ');
}

function capitalize(s: string): string {
  return s.slice(0, 1).toUpperCase() + s.slice(1);
}

/**
 * Remove backtick characters and fence marker lines, heading marks, `<`/`>`
 * characters and Markdown links/images (keeping link text), then collapse to
 * one paragraph so model text cannot inject markup.
 */
function sanitizeModelText(text: string): string {
  let t = text
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^```.*$/gm, '')
    .replace(/`/g, '')
    .replace(/</g, '')
    .replace(/>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/\s+/g, ' ').trim();
  if (t.length > 1200) t = t.slice(0, 1200);
  return t;
}

export interface RunReporterOpts {
  nightId: string;
  dryRun: boolean;
  reportsDir: string;
  generatedAt: string;
  stages: StageLog[];
  summarise?: (prompt: string) => Promise<string>;
  shift?: ShiftInfo;
}

export interface ReporterInputs {
  scout: ScoutResult | null;
  saver: SaverResult | null;
  medic: MedicResult | null;
  menders: MenderResult[];
}

export interface RunReporterResult {
  reportPath: string;
  modelSummary: boolean;
}

/**
 * Build the facts, call summarise with JSON.stringify(facts) + instructions,
 * fall back on any error or empty text, and write `<reportsDir>/<nightId>.html`.
 */
export async function runReporter(
  cfg: RunReporterOpts,
  inputs: ReporterInputs,
): Promise<RunReporterResult> {
  const facts = buildSummaryFacts(inputs.scout, inputs.saver, inputs.medic, cfg.generatedAt, inputs.menders);
  const prompt = JSON.stringify(facts) + ' Summarise in 3 to 5 short plain sentences, most urgent first, no headings, using only numbers from the facts.';

  let summary = '';
  let modelSummary = false;
  try {
    if (cfg.summarise) {
      const text = await cfg.summarise(prompt);
      summary = sanitizeModelText(text);
      modelSummary = summary.length > 0;
    }
  } catch {
    /* fall back */
  }
  if (!modelSummary) {
    summary = fallbackSummary(facts);
  }

  const dashboard = buildDashboard({
    nightId: cfg.nightId,
    generatedAt: cfg.generatedAt,
    dryRun: cfg.dryRun,
    summary,
    scout: inputs.scout,
    saver: inputs.saver,
    medic: inputs.medic,
    menders: inputs.menders,
    shift: cfg.shift,
  });
  const report = renderDashboard(dashboard);

  mkdirSync(cfg.reportsDir, { recursive: true });
  const reportPath = join(cfg.reportsDir, `${cfg.nightId}.html`);
  writeFileSync(reportPath, report, 'utf8');

  return { reportPath, modelSummary };
}
