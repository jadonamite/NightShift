import { execFileSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { sep, join } from 'node:path';
import { SCRIPTS_DIR } from './config.ts';

// ---------------------------------------------------------------------------
// Secret-path filter
// ---------------------------------------------------------------------------

const ALLOWED_ENV_BASENAMES = new Set(['.env.example', '.env.sample', '.env.template']);

const SECRET_PREFIXES = ['id_rsa', 'id_ed25519'];
const SECRET_CONTAINS = ['mnemonic'];

export function isSecretPath(filePath: string): boolean {
  const parts = filePath.split(sep);
  const basename = parts[parts.length - 1] ?? '';
  if (!basename) return false;
  const lower = basename.toLowerCase();

  // .env* are secrets unless they are the example/sample/template files.
  if (ALLOWED_ENV_BASENAMES.has(lower)) return false;
  if (lower.startsWith('.env')) return true;

  if (
    lower.endsWith('.pem') ||
    lower.endsWith('.key') ||
    lower.endsWith('.p12') ||
    lower.endsWith('.keystore')
  ) {
    return true;
  }
  // *.sqlite*  (name contains .sqlite) and *.db
  if (lower.includes('.sqlite') || lower.endsWith('.db')) return true;

  for (const prefix of SECRET_PREFIXES) {
    if (lower.startsWith(prefix)) return true;
  }
  for (const contains of SECRET_CONTAINS) {
    if (lower.includes(contains)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Scripts guard (realpath based; ~/Projects/ScriptsX is NOT excluded)
// ---------------------------------------------------------------------------

export function isScriptsPath(filePath: string, scriptsDir: string = SCRIPTS_DIR): boolean {
  let base: string;
  try {
    base = realpathSync(scriptsDir);
  } catch {
    return false; // scripts dir does not exist -> nothing is under it
  }
  let resolved: string;
  try {
    resolved = realpathSync(filePath);
  } catch {
    resolved = filePath;
  }
  return resolved === base || resolved.startsWith(base + sep);
}

// ---------------------------------------------------------------------------
// Remote-URL credential stripping (user:token@)
// ---------------------------------------------------------------------------

export function stripCredentials(remoteUrl: string): string {
  return remoteUrl.replace(/^(https?|git):\/\/[^@]*@/, '$1://');
}

// ---------------------------------------------------------------------------
// git status --porcelain=v1 -z parser
// ---------------------------------------------------------------------------

export interface PorcelainEntry {
  status: string; // e.g. " M", "M ", "??", "R "
  staged: string;
  unstaged: string;
  path: string; // destination path (for renames/copies)
  oldPath?: string; // source path for renames/copies
  mtime: string | null; // file mtime ISO date, null when the file cannot be stat'd
  category: 'modified' | 'deleted' | 'untracked';
}

function categorize(status: string): PorcelainEntry['category'] {
  if (status === '??') return 'untracked';
  if (status.includes('D')) return 'deleted';
  if (status.includes('M') || status.includes('A')) return 'modified';
  return 'modified';
}

export function parsePorcelainV1Z(output: string, cwd: string = process.cwd()): PorcelainEntry[] {
  const entries: PorcelainEntry[] = [];
  const tokens = output.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === '') {
      i++;
      continue;
    }
    const m = /^([ 0-9A-Z?]{2}) (.*)$/s.exec(token);
    if (!m) {
      i++;
      continue;
    }
    const status = m[1];
    let firstPath = m[2];
    let oldPath: string | undefined;
    let path = firstPath;

    // Renames/copies emit two NUL-terminated paths after a single status prefix:
    // git emits "<new>\0<old>" (destination path first, then source).
    const isRenameCopy = status.charAt(0) === 'R' || status.charAt(0) === 'C';
    if (isRenameCopy && i + 1 < tokens.length) {
      const next = tokens[i + 1];
      if (next !== '') {
        oldPath = next;
        path = firstPath;
        i += 2;
      } else {
        i++;
      }
    } else {
      i++;
    }

    let mtime: string | null = null;
    try {
      const st = statSync(join(cwd, path));
      mtime = st.mtime.toISOString();
    } catch {
      mtime = null; // e.g. deleted file no longer on disk
    }

    entries.push({
      status,
      staged: status.charAt(0),
      unstaged: status.charAt(1),
      path,
      oldPath,
      mtime,
      category: categorize(status),
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Read-only git runner
// ---------------------------------------------------------------------------

const ALLOWED_SUBCOMMANDS = new Set([
  'status',
  'rev-parse',
  'rev-list',
  'for-each-ref',
  'branch',
  'stash',
  'log',
  'diff',
  'format-patch',
  'check-ignore',
  'remote',
  'ls-files',
  'symbolic-ref',
]);

const STASH_ALLOWED = new Set(['list', 'show']);

// Flags that mutate state or write output, rejected for every subcommand.
const FORBIDDEN_FLAGS = new Set([
  '-o',
  '--edit-description',
  '-d',
  '-D',
  '-m',
  '-M',
  '-c',
  '-C',
  '--delete',
  '--move',
  '--copy',
  '--set-upstream-to',
  '-u',
  '--unset-upstream',
]);

function hasForbiddenFlag(args: string[]): boolean {
  return args.some((a) => a.startsWith('--output') || FORBIDDEN_FLAGS.has(a));
}

// Branch read-only args: listing/formatting only, never create/delete/rename.
const BRANCH_READ_ONLY = new Set([
  '--list',
  '-a',
  '-r',
  '-v',
  '-vv',
  '--no-color',
  '--show-current',
]);

function validateBranchArgs(args: string[]): void {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (BRANCH_READ_ONLY.has(a)) continue;
    if (a.startsWith('--format=')) continue;
    if (a === '--contains' || a === '--merged') {
      // value args allowed after these two
      if (i + 1 >= args.length) {
        throw new Error(`git branch ${a} requires a value argument`);
      }
      i++; // consume the value
      continue;
    }
    throw new Error(`git branch arg not read-only: ${a}`);
  }
}

function validateRemoteArgs(args: string[]): void {
  if (args.length === 0) return;
  if (args.length === 1 && args[0] === '-v') return;
  if (args.length === 2 && args[0] === 'get-url') return;
  throw new Error(`git remote args not read-only: ${args.join(' ')}`);
}

export function gitRun(cwd: string, subcommand: string, args: string[] = []): string {
  if (!ALLOWED_SUBCOMMANDS.has(subcommand)) {
    throw new Error(`git subcommand not in read-only allow-list: ${subcommand}`);
  }

  // Global write/output flags rejected for every subcommand.
  if (hasForbiddenFlag(args)) {
    throw new Error(`git ${subcommand} rejects write/output flag: ${args.join(' ')}`);
  }

  switch (subcommand) {
    case 'branch':
      validateBranchArgs(args);
      break;
    case 'remote':
      validateRemoteArgs(args);
      break;
    case 'symbolic-ref':
      // one positional = read (e.g. symbolic-ref HEAD); more is a write.
      if (args.length > 1) {
        throw new Error(
          `git symbolic-ref accepts at most one positional arg (read), got ${args.length}`,
        );
      }
      break;
    case 'format-patch':
      if (!args.includes('--stdout')) {
        throw new Error('git format-patch requires --stdout');
      }
      break;
    case 'stash':
      const first = args[0];
      if (!first || !STASH_ALLOWED.has(first)) {
        throw new Error(`git stash only 'list' and 'show' are allowed, got: ${first ?? '<none>'}`);
      }
      break;
  }

  // execFile only -- never a shell string. GIT_OPTIONAL_LOCKS=0 so git status
  // does not refresh the index. -c core.fsmonitor=false prefixed to args.
  // execFileSync with encoding returns a string directly.
  return execFileSync('git', ['-c', 'core.fsmonitor=false', subcommand, ...args], {
    cwd,
    env: { ...process.env, PATH: '/usr/bin:/bin', GIT_OPTIONAL_LOCKS: '0' },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 50 * 1024 * 1024,
  });
}
