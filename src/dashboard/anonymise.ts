import type { DashboardInput } from './data.ts';
import type { ScoutResult, RepoState, BranchInfo, StashInfo, RemoteInfo, RepoStatus, RepoStatusFile } from '../scout.ts';
import type { SaverResult, SaverRepoSummary, SaverSecretFinding } from '../saver.ts';
import type { MedicResult, Pm2Process, CronJob, MedicFinding, MedicFlag } from '../medic.ts';
import type { MenderResult } from '../mender.ts';
import type { ShiftInfo } from '../reporter.ts';

function createNamer(prefix: string): (input: string) => string {
  const map = new Map<string, number>();
  return (input: string): string => {
    if (!map.has(input)) {
      map.set(input, map.size + 1);
    }
    return `${prefix} ${map.get(input)!}`;
  };
}

const projectNamer = createNamer('Project');
const branchNamer = createNamer('branch');
const stashNamer = createNamer('stash');
const fileNamer = createNamer('file');
const jobNamer = createNamer('Job');

function anonymiseRepoStatusFile(file: RepoStatusFile): RepoStatusFile {
  return {
    path: fileNamer(file.path),
    mtime: file.mtime,
  };
}

function anonymiseRepoStatus(status: RepoStatus): RepoStatus {
  return {
    modified: status.modified.map(anonymiseRepoStatusFile),
    deleted: status.deleted.map(anonymiseRepoStatusFile),
    untracked: status.untracked.map(anonymiseRepoStatusFile),
  };
}

function anonymiseBranchInfo(branch: BranchInfo): BranchInfo {
  return {
    name: branchNamer(branch.name),
    noUpstream: branch.noUpstream,
    ahead: branch.ahead,
    behind: branch.behind,
    lastCommitDate: branch.lastCommitDate,
  };
}

function anonymiseStashInfo(stash: StashInfo): StashInfo {
  return {
    ref: stash.ref,
    date: stash.date,
    subject: stashNamer(stash.subject),
  };
}

function anonymiseRemoteInfo(remote: RemoteInfo): RemoteInfo {
  return {
    name: 'origin',
    url: '',
  };
}

function anonymiseRepoState(repo: RepoState): RepoState {
  return {
    path: projectNamer(repo.path),
    branch: repo.branch ? branchNamer(repo.branch) : null,
    detached: repo.detached,
    status: anonymiseRepoStatus(repo.status),
    ahead: repo.ahead,
    behind: repo.behind,
    branches: repo.branches.map(anonymiseBranchInfo),
    stashes: repo.stashes.map(anonymiseStashInfo),
    lastCommitDate: repo.lastCommitDate,
    remotes: repo.remotes.map(anonymiseRemoteInfo),
    needsSnapshot: repo.needsSnapshot,
    error: repo.error ? 'could not be read' : undefined,
  };
}

function anonymiseScoutResult(scout: ScoutResult | null): ScoutResult | null {
  if (!scout) return null;
  return {
    nightId: scout.nightId,
    scannedAt: scout.scannedAt,
    repos: scout.repos.map(anonymiseRepoState),
  };
}

function anonymiseSaverSecretFinding(finding: SaverSecretFinding): SaverSecretFinding {
  return {
    ruleId: finding.ruleId,
    path: fileNamer(finding.path),
  };
}

function anonymiseSaverRepoSummary(repo: SaverRepoSummary): SaverRepoSummary {
  return {
    path: projectNamer(repo.path),
    files: repo.files,
    patches: repo.patches,
    skipped: repo.skipped.map((s) => ({
      path: fileNamer(s.path),
      reason: s.reason.toLowerCase().includes('secret') ? 'possible secret' : 'left out',
    })),
    secretsRemoved: repo.secretsRemoved.map(anonymiseSaverSecretFinding),
  };
}

function anonymiseSaverResult(saver: SaverResult | null): SaverResult | null {
  if (!saver) return null;
  return {
    nightId: saver.nightId,
    dryRun: saver.dryRun,
    reposScanned: saver.reposScanned,
    reposSaved: saver.reposSaved,
    repos: saver.repos.map(anonymiseSaverRepoSummary),
    secretsRemoved: saver.secretsRemoved,
    committed: saver.committed,
    pushed: saver.pushed,
    outputPath: '',
    branch: 'snapshot',
  };
}

const MEDIC_FLAG_DETAILS: Record<MedicFlag, string> = {
  'failing-cron': 'The last run ended with errors.',
  'crash-loop': 'It restarts again and again.',
  'stopped': 'It is not running.',
  'stale-cron': 'It has not run lately.',
  'pm2-unavailable': 'It could not be checked.',
  'crontab-unavailable': 'It could not be checked.',
};

function anonymisePm2Process(process: Pm2Process): Pm2Process {
  return {
    name: jobNamer(process.name),
    status: process.status,
    restarts: process.restarts,
    unstableRestarts: process.unstableRestarts,
    uptimeSince: process.uptimeSince,
    cwd: '',
  };
}

function anonymiseCronJob(job: CronJob): CronJob {
  return {
    schedule: job.schedule,
    label: jobNamer(job.label),
    intervalMinutes: job.intervalMinutes,
    logPath: null,
    logMtime: job.logMtime,
    errorLines: job.errorLines,
  };
}

function anonymiseMedicFinding(finding: MedicFinding): MedicFinding {
  const subject = finding.subject === 'pm2' ? jobNamer('pm2') : jobNamer(finding.subject);
  return {
    flag: finding.flag,
    subject,
    detail: MEDIC_FLAG_DETAILS[finding.flag],
  };
}

function anonymiseMedicResult(medic: MedicResult | null): MedicResult | null {
  if (!medic) return null;
  return {
    nightId: medic.nightId,
    checkedAt: medic.checkedAt,
    processes: medic.processes.map(anonymisePm2Process),
    jobs: medic.jobs.map(anonymiseCronJob),
    findings: medic.findings.map(anonymiseMedicFinding),
  };
}

export function anonymise(input: DashboardInput): DashboardInput {
  return {
    nightId: input.nightId,
    generatedAt: input.generatedAt,
    dryRun: input.dryRun,
    summary: 'This is a public sample. Names of projects, files and jobs are replaced.',
    scout: anonymiseScoutResult(input.scout),
    saver: anonymiseSaverResult(input.saver),
    medic: anonymiseMedicResult(input.medic),
    menders: input.menders,
    shift: input.shift,
  };
}