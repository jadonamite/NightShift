import { join, dirname } from 'node:path';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import type { MenderTools } from './mender-tools.ts';

export type { MenderTools };
export { realTools } from './mender-tools.ts';

export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  file: string;
  line: number | null;
  message: string;
}

export type MenderOutcome =
  | 'merged'
  | 'rejected'
  | 'no-change'
  | 'nothing-to-do'
  | 'dry-run';

export interface MenderResult {
  nightId: string;
  checkedAt: string;
  openIssues: number;
  issue: SonarIssue | null;
  outcome: MenderOutcome;
  reason: string;
  pullRequest: number | null;
  gate: string | null;
  filesChanged: string[];
  seconds: number;
}

export interface MenderConfig {
  roundId: string;
  stateDir: string;
  repo: string;
  projectKey: string;
  dryRun: boolean;
  tools: MenderTools;
  gateTimeoutMs?: number;
  gatePollMs?: number;
}

export function parseIssues(json: unknown): SonarIssue[] {
  const obj = json as { issues?: unknown } | null;
  const issues = obj?.issues;
  if (!Array.isArray(issues)) return [];
  const out: SonarIssue[] = [];
  for (const item of issues) {
    const issue = item as Record<string, unknown>;
    const component = String(issue.component ?? '');
    const file = component.includes(':')
      ? component.slice(component.indexOf(':') + 1)
      : component;
    if (!file.startsWith('src/') || !file.endsWith('.ts')) continue;
    out.push({
      key: String(issue.key ?? ''),
      rule: String(issue.rule ?? ''),
      severity: String(issue.severity ?? ''),
      file,
      line: issue.line == null ? null : Number(issue.line),
      message: String(issue.message ?? ''),
    });
  }
  return out;
}

const SEVERITY_RANK: Record<string, number> = {
  BLOCKER: 0,
  CRITICAL: 1,
  MAJOR: 2,
  MINOR: 3,
  INFO: 4,
};

export function pickIssue(
  issues: SonarIssue[],
  tried: Set<string>,
): SonarIssue | null {
  const candidates = issues.filter((i) => !tried.has(i.key));
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const ra = SEVERITY_RANK[a.severity] ?? 99;
    const rb = SEVERITY_RANK[b.severity] ?? 99;
    if (ra !== rb) return ra - rb;
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    const la = a.line == null ? Infinity : a.line;
    const lb = b.line == null ? Infinity : b.line;
    return la - lb;
  });
  return candidates[0];
}

/** The lines around the issue, so that Tirion does not have to look for them. */
function linesAround(path: string, line: number | null): string {
  if (line === null || !existsSync(path)) return '';
  const from = Math.max(0, line - 9);
  return readFileSync(path, 'utf8')
    .split('\n')
    .slice(from, line + 8)
    .map((text, index) => `${from + index + 1}: ${text}`)
    .join('\n');
}

export function promptFor(issue: SonarIssue, code = ''): string {
  return [
    `Fix the SonarQube issue ${issue.rule} (${issue.severity}) at ${issue.file}:${issue.line ?? '?'}: ${issue.message}`,
    code === '' ? '' : `The code, with line numbers:
${code}`,
    'Make the smallest change that really removes the issue and keeps the behaviour the same. If that is not possible, change nothing.',
    'Your first action is the edit: ONE python3 heredoc script in the shell that reads the file, asserts that the old text occurs once, replaces it and writes the file. Then run `npx tsc --noEmit` once and stop. The tests are run afterwards by somebody else.',
    'Only files under src/ may change. Do not change any test, do not add a comment, do not run git, leave no extra files behind.',
  ].filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function dirExists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

function readTriedKeys(path: string): string[] {
  const arr = readJsonFile(path);
  if (Array.isArray(arr)) {
    return arr.filter((x) => typeof x === 'string') as string[];
  }
  return [];
}

function markTried(path: string, key: string): void {
  const arr = readTriedKeys(path);
  if (!arr.includes(key)) {
    arr.push(key);
    mkdirSync(join(dirname(path)), { recursive: true });
    writeFileSync(path, JSON.stringify(arr), 'utf8');
  }
}

function readResultCache(path: string): MenderResult | null {
  const value = readJsonFile(path);
  if (value && typeof value === 'object') {
    return value as MenderResult;
  }
  return null;
}

function writeResultCache(path: string, result: MenderResult): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(result, null, 2), 'utf8');
  renameSync(tmp, path);
}

function secondsSince(start: number): number {
  return Math.floor((Date.now() - start) / 1000);
}

function lastPathNumber(url: string): number | null {
  const last = url.trim().split('/').pop() ?? '';
  const n = Number(last);
  return Number.isInteger(n) && n > 0 ? n : null;
}

class Rejected extends Error {
  constructor(
    public readonly reason: string,
    public readonly outcome: MenderOutcome = 'rejected',
  ) {
    super(reason);
    this.name = 'Rejected';
  }
}

class CommandFailed extends Error {
  readonly cmd: string[];
  constructor(cmd: string[]) {
    super(`${cmd[0]} ${cmd[1] ?? ''} failed`.trimEnd());
    this.cmd = cmd;
    this.name = 'CommandFailed';
  }
}

interface MenderCtx {
  tools: MenderTools;
  repo: string;
  projectKey: string;
  cloneDir: string;
  attempt: MenderAttempt;
  gateTimeoutMs: number;
  gatePollMs: number;
}

interface MenderAttempt {
  issue: SonarIssue;
  files: string[];
  pullRequest: number | null;
  gate: string | null;
  sha: string;
}

async function quietly(ctx: MenderCtx, cmd: string[]): Promise<void> {
  await ctx.tools.run(cmd[0], cmd.slice(1), { cwd: ctx.cloneDir, timeoutMs: 60_000 });
}

async function runTool(
  tools: MenderTools,
  cmd: string[],
  opts: { cwd?: string; timeoutMs: number },
): Promise<string> {
  const res = await tools.run(cmd[0], cmd.slice(1), opts);
  if (res.code !== 0) throw new CommandFailed(cmd);
  return res.stdout;
}

async function hasChanges(tools: MenderTools, cwd: string): Promise<boolean> {
  const out = await runTool(tools, ['git', 'status', '--porcelain'], { cwd, timeoutMs: 60_000 });
  return out.trim().length > 0;
}

async function changedLines(
  tools: MenderTools,
  cwd: string,
): Promise<number> {
  const out = await runTool(tools, ['git', 'diff', '--cached', '--numstat'], { cwd, timeoutMs: 60_000 });
  let total = 0;
  for (const line of out.trim().split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    total += Number(parts[0]) || 0;
    total += Number(parts[1]) || 0;
  }
  return total;
}

async function fetchIssues(
  tools: MenderTools,
  projectKey: string,
): Promise<SonarIssue[]> {
  const json = await tools.fetchJson(
    `https://sonarcloud.io/api/issues/search?componentKeys=${projectKey}&resolved=false&ps=100`,
  );
  return parseIssues(json);
}

async function cloneRepo(
  tools: MenderTools,
  repo: string,
  cloneDir: string,
): Promise<void> {
  const parentDir = dirname(cloneDir);
  mkdirSync(parentDir, { recursive: true });
  if (dirExists(cloneDir)) {
    await runTool(tools, ['git', 'fetch', 'origin', 'main'], { cwd: cloneDir, timeoutMs: 600_000 });
  } else {
    await runTool(tools, ['gh', 'repo', 'clone', repo, cloneDir], {
      cwd: parentDir,
      timeoutMs: 600_000,
    });
  }
}

async function setupClone(
  tools: MenderTools,
  cloneDir: string,
  issue: SonarIssue,
): Promise<void> {
  await runTool(tools, ['git', 'reset', '--hard', 'origin/main'], { cwd: cloneDir, timeoutMs: 60_000 });
  await runTool(tools, ['git', 'clean', '-fd'], { cwd: cloneDir, timeoutMs: 60_000 });
  await runTool(tools, ['git', 'checkout', '-B', `lantern/${issue.key}`, 'origin/main'], { cwd: cloneDir, timeoutMs: 60_000 });
  if (!dirExists(join(cloneDir, 'node_modules'))) {
    await runTool(tools, ['npm', 'ci', '--ignore-scripts'], {
      cwd: cloneDir,
      timeoutMs: 600_000,
    });
  }
  await runTool(tools, ['git', 'config', 'user.name', 'jadonamite'], { cwd: cloneDir, timeoutMs: 60_000 });
  await runTool(tools, ['git', 'config', 'user.email', 'jadonamite@gmail.com'], { cwd: cloneDir, timeoutMs: 60_000 });
}

/** The model service often refuses calls for a while; a short new attempt works better than a long wait. */
const TIRION_ATTEMPTS = 4;
const TIRION_TIMEOUT_MS = 180_000;

async function runTirion(
  ctx: MenderCtx,
  issue: SonarIssue,
): Promise<void> {
  const prompt = promptFor(issue, linesAround(join(ctx.cloneDir, issue.file), issue.line));
  const args = [
    '--reasoning-effort', 'none',
    '--deny-tool', 'read_slice',
    '--deny-tool', 'grep',
    '--deny-tool', 'glob',
    '--prompt', prompt,
    '--access', 'workspace',
  ];
  for (let attempt = 0; attempt < TIRION_ATTEMPTS; attempt += 1) {
    await ctx.tools.run('tirion', args, { cwd: ctx.cloneDir, timeoutMs: TIRION_TIMEOUT_MS });
    if (await hasChanges(ctx.tools, ctx.cloneDir)) return;
  }
}

export function gateOf(json: unknown, pullRequest: number, sha: string): 'OK' | 'ERROR' | null {
  const data = json as { pullRequests?: unknown } | null;
  const pullRequests = data?.pullRequests;
  if (!Array.isArray(pullRequests)) return null;
  for (const item of pullRequests) {
    const pr = item as Record<string, unknown>;
    if (String(pr.key) !== String(pullRequest)) continue;
    const commit = pr.commit as Record<string, unknown> | undefined;
    const status = pr.status as Record<string, unknown> | undefined;
    if (!commit || !status) continue;
    if (String(commit.sha) !== sha) continue;
    const qgs = String(status.qualityGateStatus ?? '');
    if (qgs === 'OK' || qgs === 'ERROR') return qgs;
  }
  return null;
}

async function pollGate(
  ctx: MenderCtx,
  sha: string,
): Promise<'OK' | 'ERROR' | null> {
  const url = `https://sonarcloud.io/api/project_pull_requests/list?project=${ctx.projectKey}`;
  const deadline = Date.now() + ctx.gateTimeoutMs;
  while (Date.now() < deadline) {
    try {
      const data = (await ctx.tools.fetchJson(url)) as unknown;
      const gate = gateOf(data, ctx.attempt.pullRequest!, sha);
      if (gate !== null) return gate;
    } catch {
      // fetch errors during polling are ignored and retried
    }
    await ctx.tools.sleep(ctx.gatePollMs);
  }
  return null;
}

async function closePr(ctx: MenderCtx): Promise<void> {
  const pr = ctx.attempt.pullRequest;
  if (pr === null) return;
  await quietly(ctx, ['gh', 'pr', 'close', String(pr), '--repo', ctx.repo, '--delete-branch']);
}

async function stepCheckChanges(
  ctx: MenderCtx,
): Promise<void> {
  await runTool(ctx.tools, ['git', 'add', '-A'], { cwd: ctx.cloneDir, timeoutMs: 60_000 });
  const names = (
    await runTool(ctx.tools, ['git', 'diff', '--cached', '--name-only'], { cwd: ctx.cloneDir, timeoutMs: 60_000 })
  )
    .trim()
    .split('\n')
    .filter(Boolean);
  if (names.length === 0) {
    throw new Rejected('no change', 'no-change');
  }
  const outside = names.filter((f) => !f.startsWith('src/'));
  if (outside.length > 0) {
    throw new Rejected('changed files outside src');
  }
  if ((await changedLines(ctx.tools, ctx.cloneDir)) > 200) {
    throw new Rejected('change too large');
  }
  ctx.attempt.files = names;
}

async function stepTypeCheck(ctx: MenderCtx): Promise<void> {
  try {
    await runTool(ctx.tools, ['npx', 'tsc', '--noEmit'], { cwd: ctx.cloneDir, timeoutMs: 300_000 });
  } catch {
    throw new Rejected('type check failed');
  }
}

async function stepTest(ctx: MenderCtx): Promise<void> {
  try {
    await runTool(ctx.tools, ['npm', 'test'], { cwd: ctx.cloneDir, timeoutMs: 300_000 });
  } catch {
    throw new Rejected('tests failed');
  }
}

async function stepSecrets(ctx: MenderCtx): Promise<void> {
  try {
    await runTool(ctx.tools, ['gitleaks', 'git', '--staged', '--no-banner', '--redact'], { cwd: ctx.cloneDir, timeoutMs: 300_000 });
  } catch {
    throw new Rejected('secret check failed');
  }
}

async function stepCommit(ctx: MenderCtx): Promise<void> {
  await runTool(ctx.tools, ['git', 'commit', '-m', `Fix ${ctx.attempt.issue.rule} in ${ctx.attempt.issue.file}`], { cwd: ctx.cloneDir, timeoutMs: 60_000 });
  const sha = (
    await runTool(ctx.tools, ['git', 'rev-parse', 'HEAD'], { cwd: ctx.cloneDir, timeoutMs: 60_000 })
  ).trim();
  ctx.attempt.sha = sha;
}

async function stepPushBranch(ctx: MenderCtx): Promise<void> {
  await runTool(ctx.tools, ['git', 'push', '--force', '-u', 'origin', `lantern/${ctx.attempt.issue.key}`], { cwd: ctx.cloneDir, timeoutMs: 60_000 });
}

async function stepCreatePr(ctx: MenderCtx): Promise<void> {
  const issue = ctx.attempt.issue;
  const body = `SonarQube issue ${issue.key} (${issue.rule}) in ${issue.file}.\n\nThe fix was written by Tirion. It is merged only when the SonarQube quality gate passes.`;
  const prUrl = await runTool(ctx.tools, [
    'gh', 'pr', 'create',
    '--repo', ctx.repo,
    '--base', 'main',
    '--head', `lantern/${issue.key}`,
    '--title', `Fix ${issue.rule} in ${issue.file}`,
    '--body', body,
  ], { cwd: ctx.cloneDir, timeoutMs: 60_000 });
  const pr = lastPathNumber(prUrl);
  if (pr === null) {
    throw new Rejected('gh pr create failed');
  }
  ctx.attempt.pullRequest = pr;
}

async function stepPollGate(ctx: MenderCtx): Promise<void> {
  const gate = await pollGate(ctx, ctx.attempt.sha);
  ctx.attempt.gate = gate ?? 'timeout';
  if (gate === null) {
    throw new Rejected('no quality gate result in time');
  }
  if (gate === 'ERROR') {
    throw new Rejected('quality gate failed');
  }
}

async function stepMerge(ctx: MenderCtx): Promise<void> {
  const sha = ctx.attempt.sha;
  try {
    await runTool(ctx.tools, ['git', 'push', 'origin', `${sha}:refs/heads/main`], { cwd: ctx.cloneDir, timeoutMs: 60_000 });
  } catch {
    throw new Rejected('merge refused');
  }
  await ctx.tools.sleep(5_000);
  await quietly(ctx, ['git', 'push', 'origin', '--delete', `lantern/${ctx.attempt.issue.key}`]);
}

function baseResult(
  cfg: MenderConfig,
  checkedAt: string,
  openIssues: number,
  issue: SonarIssue | null,
): MenderResult {
  return {
    nightId: cfg.roundId,
    checkedAt,
    openIssues,
    issue,
    outcome: 'nothing-to-do',
    reason: '',
    pullRequest: null,
    gate: null,
    filesChanged: [],
    seconds: 0,
  };
}

async function attemptRound(ctx: MenderCtx): Promise<{ outcome: MenderOutcome; reason: string }> {
  try {
    await cloneRepo(ctx.tools, ctx.repo, ctx.cloneDir);
    await setupClone(ctx.tools, ctx.cloneDir, ctx.attempt.issue);
    await runTirion(ctx, ctx.attempt.issue);
    await stepCheckChanges(ctx);
    await stepTypeCheck(ctx);
    await stepTest(ctx);
    await stepSecrets(ctx);
    await stepCommit(ctx);
    await stepPushBranch(ctx);
    await stepCreatePr(ctx);
    await stepPollGate(ctx);
    await stepMerge(ctx);
    return { outcome: 'merged', reason: 'quality gate passed' };
  } catch (err) {
    await closePr(ctx);
    if (err instanceof Rejected) {
      return { outcome: err.outcome, reason: err.reason };
    } else if (err instanceof CommandFailed) {
      return { outcome: 'rejected', reason: `${err.cmd[0]} ${err.cmd[1] ?? ''} failed`.trimEnd() };
    } else {
      throw err;
    }
  }
}

export async function runMender(
  cfg: MenderConfig,
): Promise<MenderResult> {
  const start = Date.now();
  const checkedAt = new Date().toISOString();
  const cloneDir = join(cfg.stateDir, 'mender', 'repo');
  const triedPath = join(cfg.stateDir, 'mender-tried.json');
  const attempt: MenderAttempt = {
    issue: { key: '', rule: '', severity: '', file: '', line: null, message: '' },
    files: [],
    pullRequest: null,
    gate: null,
    sha: '',
  };
  const ctx: MenderCtx = {
    tools: cfg.tools,
    repo: cfg.repo,
    projectKey: cfg.projectKey,
    cloneDir,
    attempt,
    gateTimeoutMs: cfg.gateTimeoutMs ?? 600_000,
    gatePollMs: cfg.gatePollMs ?? 15_000,
  };
  const cachePath = join(cfg.stateDir, cfg.roundId, 'mender.json');

  const cached = readResultCache(cachePath);
  if (cached !== null) return cached;

  const issues = await fetchIssues(cfg.tools, cfg.projectKey);
  const tried = new Set(readTriedKeys(triedPath));
  const issue = pickIssue(issues, tried);

  let result: MenderResult;
  if (issue === null) {
    result = {
      ...baseResult(cfg, checkedAt, issues.length, null),
      outcome: 'nothing-to-do',
      reason: 'nothing to do',
      seconds: secondsSince(start),
    };
  } else if (cfg.dryRun) {
    result = {
      ...baseResult(cfg, checkedAt, issues.length, issue),
      outcome: 'dry-run',
      reason: 'dry run',
      seconds: secondsSince(start),
    };
  } else {
    markTried(triedPath, issue.key);
    ctx.attempt.issue = issue;
    const { outcome, reason } = await attemptRound(ctx);
    result = {
      ...baseResult(cfg, checkedAt, issues.length, issue),
      outcome,
      reason,
      pullRequest: ctx.attempt.pullRequest,
      gate: ctx.attempt.gate,
      filesChanged: ctx.attempt.files.length > 0 ? ctx.attempt.files : [],
      seconds: secondsSince(start),
    };
  }

  writeResultCache(cachePath, result);
  return result;
}