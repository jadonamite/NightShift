import { readdirSync, statSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { gitRun, parsePorcelainV1Z, type PorcelainEntry, isScriptsPath } from './safety.ts';
import { PROJECTS_ROOT, SCRIPTS_DIR, STATE_DIR } from './config.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RepoStatusFile {
  path: string;
  mtime: string | null;
}

export interface RepoStatus {
  modified: RepoStatusFile[];
  deleted: RepoStatusFile[];
  untracked: RepoStatusFile[];
}

export interface BranchInfo {
  name: string;
  noUpstream: boolean;
  ahead: number;
  behind: number;
  lastCommitDate: string | null;
}

export interface StashInfo {
  ref: string;
  date: string | null;
  subject: string;
}

export interface RemoteInfo {
  name: string;
  url: string;
}

export interface RepoState {
  path: string; // relative to PROJECTS_ROOT
  branch: string | null;
  detached: boolean;
  status: RepoStatus;
  ahead: number;
  behind: number;
  branches: BranchInfo[];
  stashes: StashInfo[];
  lastCommitDate: string | null;
  remotes: RemoteInfo[];
  needsSnapshot: boolean;
  error?: string;
}

export interface ScoutResult {
  nightId: string;
  scannedAt: string;
  repos: RepoState[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MAX_DEPTH = 4;

const PRUNE_DIRS = new Set([
  'node_modules',
  '.next',
  'dist',
  '.venv',
  'venv',
  'target',
  '.git',
]);

function gitOrNull(cwd: string, subcommand: string, args: string[] = []): string | null {
  try {
    return gitRun(cwd, subcommand, args);
  } catch {
    return null;
  }
}

function toInt(value: string | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function statusOf(entry: PorcelainEntry): 'modified' | 'deleted' | 'untracked' {
  return entry.category;
}

// ---------------------------------------------------------------------------
// Repo discovery (max depth 4, prune before descending)
// ---------------------------------------------------------------------------

export function findRepos(
  root: string = PROJECTS_ROOT,
  maxDepth: number = MAX_DEPTH,
  scriptsDir: string = join(root, 'Scripts'),
  stateDir: string = STATE_DIR,
): string[] {
  const repos: string[] = [];

  function walk(dir: string, depth: number): void {
    if (depth > maxDepth) return;
    // Prune the Scripts dir before any readdir/stat of it.
    if (isScriptsPath(dir, scriptsDir)) return;

    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }

    for (const entry of entries) {
      const full = join(dir, entry);

      // Prune Scripts (and anything under it) before stat/read.
      if (isScriptsPath(full, scriptsDir)) continue;

      // Lantern's own state holds its backup clone, which is not a user project.
      if (full === stateDir) continue;

      // Prune well-known dependency/build dirs and .git internals.
      if (PRUNE_DIRS.has(entry)) continue;

      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;

      const gitDir = join(full, '.git');
      let isRepo = false;
      try {
        isRepo = statSync(gitDir).isDirectory();
      } catch {
        /* If we can't stat .git, it might be a repo with unreadable .git dir.
           Check if .git exists in the directory listing. */
        try {
          const entries = readdirSync(full);
          isRepo = entries.includes('.git');
        } catch {
          /* not a repo */
        }
      }

      if (isRepo) {
        repos.push(full);
        // Keep descending into a repo to find nested repos.
        walk(full, depth + 1);
      } else {
        walk(full, depth + 1);
      }
    }
  }

  walk(root, 0);
  return repos;
}

// ---------------------------------------------------------------------------
// Per-repo read-only collection
// ---------------------------------------------------------------------------

function currentBranch(cwd: string): { branch: string | null; detached: boolean } {
  // symbolic-ref HEAD names the current branch; fails when detached.
  const ref = gitOrNull(cwd, 'symbolic-ref', ['--short', 'HEAD']);
  if (ref !== null) {
    return { branch: ref.trim() || null, detached: false };
  }
  const abbrev = gitOrNull(cwd, 'rev-parse', ['--abbrev-ref', 'HEAD']);
  return { branch: abbrev ? abbrev.trim() : null, detached: true };
}

function repoStatus(cwd: string): { status: RepoStatus; error?: string } {
  const status: RepoStatus = { modified: [], deleted: [], untracked: [] };
  const out = gitOrNull(cwd, 'status', ['--porcelain=v1', '-z', '--untracked-files=all']);
  if (out === null) {
    return { status, error: 'git status failed' };
  }
  const entries = parsePorcelainV1Z(out, cwd);
  for (const e of entries) {
    const file: RepoStatusFile = { path: e.path, mtime: e.mtime };
    switch (statusOf(e)) {
      case 'modified':
        status.modified.push(file);
        break;
      case 'deleted':
        status.deleted.push(file);
        break;
      case 'untracked':
        status.untracked.push(file);
        break;
    }
  }
  return { status, error: undefined };
}

function currentAheadBehind(cwd: string): { ahead: number; behind: number } {
  const out = gitOrNull(cwd, 'rev-list', ['--left-right', '--count', '@{u}...HEAD']);
  if (!out) return { ahead: 0, behind: 0 };
  const parts = out.trim().split(/\s+/);
  // rev-list --left-right --count prints "<left> <right>"
  // left = commits upstream has that HEAD lacks (behind)
  // right = commits HEAD has that upstream lacks (ahead)
  return { ahead: toInt(parts[1]), behind: toInt(parts[0]) };
}

function branches(cwd: string): BranchInfo[] {
  const result: BranchInfo[] = [];
  const out = gitOrNull(
    cwd,
    'for-each-ref',
    [
      'refs/heads/',
      '--format=%(refname:short)|%(upstream:short)|%(upstream:track)|%(committerdate:iso-strict)',
    ],
  );
  if (!out) return result;
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [name, upstream, track, lastCommitDate] = line.split('|');
    const noUpstream = !upstream || upstream === '';
    const trackStr = track || '';
    const aheadMatch = trackStr.match(/\[ahead (\d+)/);
    const behindMatch = trackStr.match(/\[behind (\d+)/);
    result.push({
      name: name || '',
      noUpstream,
      ahead: aheadMatch ? toInt(aheadMatch[1]) : 0,
      behind: behindMatch ? toInt(behindMatch[1]) : 0,
      lastCommitDate: lastCommitDate || null,
    });
  }
  return result;
}

function stashes(cwd: string): StashInfo[] {
  const result: StashInfo[] = [];
  const out = gitOrNull(cwd, 'stash', ['list', '--format=%gd|%cs|%s']);
  if (!out) return result;
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [ref, date, subject] = line.split('|');
    result.push({ ref: ref || '', date: date || null, subject: subject || '' });
  }
  return result;
}

function lastCommitDate(cwd: string): string | null {
  const out = gitOrNull(cwd, 'log', ['-1', '--format=%ci']);
  return out ? out.trim() || null : null;
}

function remotes(cwd: string): RemoteInfo[] {
  const result: RemoteInfo[] = [];
  const seen = new Set<string>();
  const out = gitOrNull(cwd, 'remote', ['-v']);
  if (!out) return result;
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    // "<name>\t<url> (fetch)" or "<name>\t<url> (push)"
    const m = /^(\S+)\s+(\S+)\s\((fetch|push)\)$/.exec(line);
    if (!m) continue;
    const name = m[1];
    let url = m[2];
    if (seen.has(name)) continue;
    seen.add(name);
    // strip user:token@ credentials
    url = url.replace(/^(https?|git):\/\/[^@\/#?]*:[^@\/#?]*@/, '$1://');
    result.push({ name, url });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Scout entry point
// ---------------------------------------------------------------------------

export function runScout(opts: {
  nightId: string;
  scannedAt: string;
  projectsRoot?: string;
}): ScoutResult {
  const { nightId, scannedAt, projectsRoot = PROJECTS_ROOT } = opts;

  // Cache: if .state/<night>/scout.json exists, return it.
  const cachePath = join(STATE_DIR, nightId, 'scout.json');
  try {
    const cached = readFileSync(cachePath, 'utf8');
    return JSON.parse(cached) as ScoutResult;
  } catch {
    /* cache miss -> scan */
  }

  const repoPaths = findRepos(projectsRoot);
  const repos: RepoState[] = [];

  for (const absPath of repoPaths) {
    const relPath = absPath === projectsRoot ? '.' : absPath.slice(projectsRoot.length).replace(/^\//, '');

    const { branch, detached } = currentBranch(absPath);
    const { status, error } = repoStatus(absPath);
    const { ahead, behind } = currentAheadBehind(absPath);
    const branchInfos = branches(absPath);
    const stashInfos = stashes(absPath);
    const lastCommit = lastCommitDate(absPath);
    const remoteInfos = remotes(absPath);

    const dirty =
      status.modified.length > 0 ||
      status.deleted.length > 0 ||
      status.untracked.length > 0;
    const hasLocalOnlyBranch = branchInfos.some((b) => b.noUpstream);
    const hasStash = stashInfos.length > 0;

    repos.push({
      path: relPath,
      branch,
      detached,
      status,
      ahead,
      behind,
      branches: branchInfos,
      stashes: stashInfos,
      lastCommitDate: lastCommit,
      remotes: remoteInfos,
      needsSnapshot: dirty || hasLocalOnlyBranch || ahead > 0 || hasStash || !!error,
      error,
    });
  }

  const result: ScoutResult = { nightId, scannedAt, repos };

  try {
    mkdirSync(join(STATE_DIR, nightId), { recursive: true });
    writeFileSync(cachePath, JSON.stringify(result, null, 2), 'utf8');
  } catch {
    /* cache write failure does not fail the scan */
  }

  return result;
}
