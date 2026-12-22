import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { gitRun, isSecretPath } from './safety.ts';
import { PROJECTS_ROOT, STATE_DIR } from './config.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SaverConfig {
  /** Backup remote URL or path. Defaults to a local bare repo. */
  backupRemote: string;
  /** State dir holding .state/backup-work and .state/<night>. */
  stateDir: string;
  /** Night id (YYYY-MM-DD). */
  nightId: string;
  /** When true, stage and scan but never commit or push. */
  dryRun: boolean;
  /** Root under which scanned repos live (to rebuild absolute paths). */
  projectsRoot?: string;
}

export interface SaverSecretFinding {
  ruleId: string;
  path: string;
}

export interface RepoManifest {
  sourcePath: string;
  headSha: string | null;
  branch: string | null;
  saved: { files: string[]; patches: string[] };
  skipped: { path: string; reason: string }[];
  secretsRemoved: SaverSecretFinding[];
}

export interface SaverResult {
  nightId: string;
  dryRun: boolean;
  reposScanned: number;
  reposSaved: number;
  secretsRemoved: number;
  committed: boolean;
  pushed: boolean;
  outputPath: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const AUTHOR_NAME = 'Night Shift';
const AUTHOR_EMAIL = 'nightshift@localhost';
const REFUSED_BRANCHES = new Set(['main', 'master']);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function nightBranch(nightId: string): string {
  return `snapshot/${nightId}`;
}

function ensureDir(p: string): void {
  mkdirSync(p, { recursive: true });
}

function execGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function gitOrNull(cwd: string, subcommand: string, args: string[] = []): string | null {
  try {
    return gitRun(cwd, subcommand, args);
  } catch {
    return null;
  }
}

function copyDir(src: string, dest: string): void {
  ensureDir(dest);
  for (const entry of readdirSync(src)) {
    const s = join(src, entry);
    const d = join(dest, entry);
    try {
      const st = statSync(s);
      if (st.isDirectory()) {
        copyDir(s, d);
      } else {
        copyFileSync(s, d);
      }
    } catch {
      // best-effort copy; skip unreadable entries
    }
  }
}

/**
 * Run gitleaks fail-closed over `staging`, writing `reportPath`.
 * Exit 0 = no findings; exit 1 = findings (report must exist and parse as a
 * JSON array). Any other outcome (ENOENT because gitleaks is not installed,
 * other exit code, missing or unparseable report) throws an Error mentioning
 * gitleaks.
 */
function scanGitleaks(staging: string, reportPath: string): unknown[] {
  // Delete any stale report file before running gitleaks.
  rmSync(reportPath, { force: true });
  let exitCode: number | null = null;
  try {
    execFileSync(
      'gitleaks',
      [
        'dir',
        staging,
        '--no-banner',
        '--redact',
        '--report-format',
        'json',
        '--report-path',
        reportPath,
        '--exit-code',
        '1',
      ],
      { encoding: 'utf8' },
    );
    exitCode = 0;
  } catch (err) {
    const e = err as { code?: number; status?: number; message?: string };
    exitCode = e.code ?? e.status ?? null;
    if (exitCode !== 1) {
      throw new Error(
        `gitleaks scan failed: gitleaks exited with code ${exitCode ?
          exitCode
          : 'unknown'} (${e.message ?? String(err)})`,
      );
    }
    // exit 1 = findings, expected; fall through to read the report.
  }
  let raw: string;
  try {
    raw = readFileSync(reportPath, 'utf8');
  } catch {
    throw new Error('gitleaks: report file missing after scan');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('gitleaks: report is not valid JSON');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('gitleaks: report is not a JSON array');
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Backup remote / work clone (these are NOT scanned repos; writes are allowed)
// ---------------------------------------------------------------------------

/** Create the bare backup remote if it is missing. */
function ensureRemote(backupRemote: string): void {
  if (existsSync(backupRemote)) return;
  execFileSync('git', ['init', '--bare', backupRemote], { encoding: 'utf8' });
}

/** Ensure a work clone exists at workClone, created from backupRemote. */
function ensureWorkClone(backupRemote: string, workClone: string): void {
  if (existsSync(workClone)) return;
  ensureRemote(backupRemote);
  try {
    execFileSync('git', ['clone', backupRemote, workClone], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch {
    // Remote is empty or clone failed; start an empty work clone.
    execFileSync('git', ['init', workClone], { encoding: 'utf8' });
  }
}

/** Make sure the work clone is on branch snapshot/<night>. */
function ensureSnapshotBranch(workClone: string, nightId: string): void {
  const branch = nightBranch(nightId);
  let hasCommits = false;
  try {
    execGit(workClone, ['rev-parse', '--verify', 'HEAD']);
    hasCommits = true;
  } catch {
    /* no commits yet */
  }
  if (!hasCommits) {
    execGit(workClone, ['checkout', '--orphan', branch]);
    return;
  }
  try {
    execGit(workClone, ['checkout', branch]);
    return;
  } catch {
    /* local branch absent */
  }
  try {
    execGit(workClone, ['checkout', '-b', branch, `origin/${branch}`]);
    return;
  } catch {
    /* remote branch absent */
  }
  execGit(workClone, ['checkout', '--orphan', branch]);
}

/** Assert the work clone is on snapshot/<night> and refuse main/master. */
function assertSnapshotBranch(workClone: string, nightId: string): void {
  const expected = nightBranch(nightId);
  let branch: string;
  try {
    branch = execGit(workClone, ['symbolic-ref', '--short', 'HEAD']).trim();
  } catch {
    branch = gitOrNull(workClone, 'rev-parse', ['--abbrev-ref', 'HEAD']) ?? 'HEAD';
  }
  if (REFUSED_BRANCHES.has(branch)) {
    throw new Error(`Refusing to commit on ${expected}: branch is ${branch}`);
  }
  if (branch !== expected) {
    throw new Error(`Refusing to commit: expected branch ${expected}, got ${branch}`);
  }
}

// ---------------------------------------------------------------------------
// Scanned-repo read-only helpers (all go through safety.ts gitRun)
// ---------------------------------------------------------------------------

/** True when filePath is ignored by the scanned repo's gitignore. */
function isIgnored(cwd: string, filePath: string): boolean {
  const abs = resolve(cwd, filePath);
  try {
    // Exit 0 => ignored. Exit 1 => not ignored (throws under execFileSync).
    gitRun(cwd, 'check-ignore', ['-q', abs]);
    return true;
  } catch {
    return false;
  }
}

/** Upstream short name for a branch, or null when it has no upstream. */
function upstreamOf(absPath: string, branchName: string): string | null {
  const out = gitOrNull(absPath, 'rev-parse', [
    '--abbrev-ref',
    `${branchName}@{upstream}`,
  ]);
  return out ? out.trim() : null;
}

// ---------------------------------------------------------------------------
// Saver entry point
// ---------------------------------------------------------------------------

export function runSaver(
  cfg: SaverConfig,
  scout: { repos: readonly RepoStateLike[] },
): SaverResult {
  const {
    backupRemote,
    stateDir,
    nightId,
    dryRun,
    projectsRoot = PROJECTS_ROOT,
  } = cfg;
  const branch = nightBranch(nightId);

  const workClone = join(stateDir, 'backup-work');
  const staging = join(stateDir, nightId, 'saver-staging');
  const outputPath = join(stateDir, nightId, 'saver.json');

  // Refuse a backup remote equal to any scanned repo's own remote.
  for (const repo of scout.repos) {
    for (const remote of repo.remotes) {
      if (remote.url === backupRemote) {
        throw new Error(
          `Refusing: BACKUP_REMOTE equals scanned repo remote ${remote.name}=${remote.url}`,
        );
      }
    }
  }

  ensureDir(join(stateDir, nightId));
  rmSync(staging, { recursive: true, force: true });
  ensureDir(staging);

  let reposSaved = 0;
  let secretsRemoved = 0;
  const manifests: Record<string, RepoManifest> = {};

  for (const repo of scout.repos) {
    if (!repo.needsSnapshot) continue;

    reposSaved++;
    const absPath =
      repo.path === '.' || repo.path === ''
        ? projectsRoot
        : join(projectsRoot, repo.path);
    const relPath = repo.path === '.' || repo.path === '' ? '.' : repo.path;

    const repoStaging = join(staging, relPath);
    const filesDir = join(repoStaging, 'files');
    const patchesDir = join(repoStaging, 'patches');
    ensureDir(filesDir);
    ensureDir(patchesDir);

    const manifest: RepoManifest = {
      sourcePath: absPath,
      headSha: null,
      branch: repo.branch,
      saved: { files: [], patches: [] },
      skipped: [],
      secretsRemoved: [],
    };
    manifest.headSha = gitOrNull(absPath, 'rev-parse', ['HEAD']) ?? null;

    // --- files/… : copies of modified + untracked files that pass the filter ---
    const candidateFiles = [...repo.status.modified, ...repo.status.untracked];
    // Tracked modified/deleted paths to include in working.diff.
    const diffPaths: string[] = [];

    for (const file of candidateFiles) {
      const fpath = file.path;

      if (isSecretPath(fpath)) {
        manifest.skipped.push({ path: fpath, reason: 'secret' });
        continue;
      }
      if (isIgnored(absPath, fpath)) {
        manifest.skipped.push({ path: fpath, reason: 'ignored' });
        continue;
      }

      const absFile = join(absPath, fpath);
      let size = 0;
      try {
        size = statSync(absFile).size;
      } catch {
        size = 0;
      }
      if (size > MAX_FILE_BYTES) {
        manifest.skipped.push({ path: fpath, reason: 'too-large' });
        continue;
      }

      const dest = join(filesDir, fpath);
      ensureDir(dirname(dest));
      try {
        copyFileSync(absFile, dest);
        manifest.saved.files.push(join(relPath, 'files', fpath));
      } catch {
        manifest.skipped.push({ path: fpath, reason: 'unreadable' });
      }
    }

    // Tracked modified/deleted files for the working diff.
    for (const entry of [...repo.status.modified, ...repo.status.deleted]) {
      const fpath = entry.path;
      if (isSecretPath(fpath) || isIgnored(absPath, fpath)) continue;
      diffPaths.push(fpath);
    }

    // --- patches/working.diff ---
    if (diffPaths.length > 0) {
      const diff = gitOrNull(absPath, 'diff', [
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        'HEAD',
        '--binary',
        '--',
        ...diffPaths,
      ]);
      writeFileSync(join(patchesDir, 'working.diff'), diff ?? '', 'utf8');
      manifest.saved.patches.push(join(relPath, 'patches', 'working.diff'));
    }

    // --- patches/branch-<name>.patch ---
    for (const br of repo.branches) {
      if (!br.noUpstream && br.ahead <= 0) continue; // local-only or ahead only
      const safeName = br.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const out =
        br.noUpstream
          ? gitOrNull(absPath, 'format-patch', [
              '--no-ext-diff',
              '--no-textconv',
              '--no-color',
              '--stdout',
              '-20',
              br.name,
            ])
          : gitOrNull(absPath, 'format-patch', [
              '--no-ext-diff',
              '--no-textconv',
              '--no-color',
              '--stdout',
              `${upstreamOf(absPath, br.name) ?? br.name}..${br.name}`,
            ]);
      const patchName = `branch-${safeName}.patch`;
      writeFileSync(join(patchesDir, patchName), out ?? '', 'utf8');
      manifest.saved.patches.push(join(relPath, 'patches', patchName));
    }

    // --- patches/stash-<n>.patch ---
    for (const st of repo.stashes) {
      const out = gitOrNull(absPath, 'stash', [
        'show',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '-p',
        '--include-untracked',
        st.ref,
      ]);
      const patchName = `stash-${st.ref.replace(/[^a-zA-Z0-9._-]/g, '_')}.patch`;
      writeFileSync(join(patchesDir, patchName), out ?? '', 'utf8');
      manifest.saved.patches.push(join(relPath, 'patches', patchName));
    }

    manifests[relPath] = manifest;
  }

  // Write manifests (first pass).
  for (const [relPath, manifest] of Object.entries(manifests)) {
    writeFileSync(
      join(staging, relPath, 'MANIFEST.json'),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );
  }

  // --- gitleaks scan over the staging tree (fail closed) ---
  const reportPath = join(stateDir, nightId, 'gitleaks-report.json');
  const findings = scanGitleaks(staging, reportPath);

  const removedFiles = new Set<string>();
  for (const finding of findings as Record<string, unknown>[]) {
    const fpath = String(finding.File ?? finding.file ?? '');
    if (!fpath) continue;
    const absResolved = resolve(staging, fpath);
    let rel: string;
    try {
      rel = relative(staging, absResolved);
    } catch {
      throw new Error(`gitleaks: finding path escapes staging: ${fpath}`);
    }
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error(`gitleaks: finding path escapes staging: ${fpath}`);
    }
    const ruleId = String(finding.RuleID ?? finding.ruleId ?? 'unknown');

    // Match the finding to the manifest that owns it (longest staging-relative prefix match).
    let bestRepoRel: string | null = null;
    for (const repoRel of Object.keys(manifests)) {
      if (rel === repoRel || rel.startsWith(repoRel + sep) || repoRel === '.') {
        if (bestRepoRel === null || repoRel.length > bestRepoRel.length) {
          bestRepoRel = repoRel;
        }
      }
    }
    const manifest = bestRepoRel ? manifests[bestRepoRel] : null;

    if (!removedFiles.has(rel)) {
      // Remove the flagged file from the snapshot exactly once.
      try {
        rmSync(join(staging, rel), { recursive: true, force: true });
      } catch {
        /* already gone */
      }
      removedFiles.add(rel);
      secretsRemoved++;
      if (manifest) {
        manifest.saved.files = manifest.saved.files.filter((p) => p !== rel);
        manifest.saved.patches = manifest.saved.patches.filter((p) => p !== rel);
      }
    }
    // Record every ruleId for the removed file.
    if (manifest) {
      manifest.secretsRemoved.push({ ruleId, path: rel });
    }
  }

  // Rewrite manifests with secretsRemoved recorded.
  for (const [relPath, manifest] of Object.entries(manifests)) {
    writeFileSync(
      join(staging, relPath, 'MANIFEST.json'),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );
  }

  // --- verify: rescan staging; any remaining finding aborts commit/push ---
  const verifyReport = join(stateDir, nightId, 'gitleaks-verify.json');
  const verifyFindings = scanGitleaks(staging, verifyReport);
  if (verifyFindings.length > 0) {
    throw new Error(
      'gitleaks: findings remain after secret removal; refusing to commit or push',
    );
  }

  let committed = false;
  let pushed = false;

  if (!dryRun) {
    ensureRemote(backupRemote);
    ensureWorkClone(backupRemote, workClone);
    ensureSnapshotBranch(workClone, nightId);

    // Replace the snapshot tree: drop everything except .git.
    for (const entry of readdirSync(workClone)) {
      if (entry === '.git') continue;
      rmSync(join(workClone, entry), { recursive: true, force: true });
    }
    copyDir(staging, workClone);

    assertSnapshotBranch(workClone, nightId);

    execGit(workClone, ['add', '-A']);

    let changed = true;
    try {
      execGit(workClone, ['diff', '--cached', '--quiet']);
      changed = false;
    } catch {
      changed = true;
    }

    if (changed) {
      const commitEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: AUTHOR_NAME,
        GIT_AUTHOR_EMAIL: AUTHOR_EMAIL,
        GIT_COMMITTER_NAME: AUTHOR_NAME,
        GIT_COMMITTER_EMAIL: AUTHOR_EMAIL,
      };
      execFileSync(
        'git',
        [
          'commit',
          '--author',
          `${AUTHOR_NAME} <${AUTHOR_EMAIL}>`,
          '-m',
          `Night Shift snapshot ${nightId}`,
        ],
        { cwd: workClone, encoding: 'utf8', env: commitEnv },
      );
      execFileSync(
        'git',
        ['push', 'origin', branch],
        { cwd: workClone, encoding: 'utf8', env: commitEnv },
      );
      committed = true;
      pushed = true;
    }
  }

  const result: SaverResult = {
    nightId,
    dryRun,
    reposScanned: scout.repos.length,
    reposSaved,
    secretsRemoved,
    committed,
    pushed,
    outputPath,
  };

  writeFileSync(outputPath, JSON.stringify(result, null, 2), 'utf8');
  return result;
}

// ---------------------------------------------------------------------------
// RepoStateLike: structural mirror of scout.ts RepoState fields we consume.
// ---------------------------------------------------------------------------

export interface RepoStateLike {
  path: string;
  branch: string | null;
  status: {
    modified: { path: string; mtime: string | null }[];
    deleted: { path: string; mtime: string | null }[];
    untracked: { path: string; mtime: string | null }[];
  };
  branches: {
    name: string;
    noUpstream: boolean;
    ahead: number;
    behind: number;
    lastCommitDate: string | null;
  }[];
  stashes: { ref: string; date: string | null; subject: string }[];
  remotes: { name: string; url: string }[];
  needsSnapshot: boolean;
}
