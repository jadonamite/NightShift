# Night Shift — specification

Four agents run overnight on one Linux laptop, one after another, and leave a Morning Report.
They run on Omega (`@future-agi/omega-core`, durable runs in SQLite) and use an NVIDIA NIM
model through Omega's `ChatCompletionsCompatibleProvider`.

## Hard rules (every line of code must respect these)

1. **Never read, list, stat or open anything under `~/Projects/Scripts`.** Repo discovery must
   prune that path before descending. pm2 processes whose `pm_cwd` is inside it are reported by
   name, status and restart count from `pm2 jlist` only.
2. **Never change the user's repos.** Git commands against a scanned repo are read-only and run
   with `GIT_OPTIONAL_LOCKS=0` and `-c core.fsmonitor=false`, so `git status` does not refresh
   the index. Never `add`, `commit`, `stash push`, `checkout`, `fetch`, `push`, `gc` or write
   anything inside a scanned repo or its `.git`.
3. **Never print, copy or commit a secret.** Skip `.env*` files (except `.env.example`,
   `.env.sample`, `.env.template`), `*.pem`, `*.key`, `*.p12`, `*.keystore`, `id_rsa*`,
   `id_ed25519*`, `*mnemonic*`, `*.sqlite*`, `*.db` and anything `git check-ignore` reports as ignored.
   Everything Saver stages is scanned with `gitleaks` before it is committed; a file with a
   finding is removed from the snapshot. Reports name the file and the gitleaks rule id, never
   the matched text. Log excerpts are never copied into reports: only counts.
4. **Restart nothing.** Medic only reads (`pm2 jlist`, `crontab -l`, log mtimes, line counts).
5. **The backup target is never `main`, never a scanned repo's own remote.** Saver commits only
   to `snapshot/<YYYY-MM-DD>` branches of the backup repo.
6. No package from the npm `@omega` scope. Omega is `@future-agi/omega-core`.

## Layout

```
package.json            type: module; deps @future-agi/omega-core 1.9.0; dev: tsx, typescript, @types/node
tsconfig.json           strict, NodeNext
src/config.ts           paths + env (see Config)
src/safety.ts           secret-path filter, Scripts guard, redaction helpers, read-only git runner
src/scout.ts            Scout
src/saver.ts            Saver
src/medic.ts            Medic
src/reporter.ts         Reporter
src/omega.ts            Omega runtime, provider, agent specs, tools, SQLite durable controller
src/night.ts            entry point: runs one night, resumable
bin/night-shift.sh      loads NVIDIA_API_KEY from the env file without echoing it, runs src/night.ts
test/*.test.ts          node:test unit tests for safety.ts and the pure parts of each agent
runs/                   run logs (gitignored contents except .gitkeep)
reports/                Morning Reports (committed)
.state/                 per-night JSON results + .omega/runs.sqlite (gitignored)
```

## Config (`src/config.ts`)

- `PROJECTS_ROOT` default `~/Projects`; `SCRIPTS_DIR` = `PROJECTS_ROOT/Scripts` (excluded).
- `BACKUP_REMOTE` default `~/NightShiftBackup.git` (a local bare repo Saver creates with
  `git init --bare` if missing). May later be set to a private GitHub URL. Saver refuses a
  `BACKUP_REMOTE` equal to any scanned repo's remote URL.
- `STATE_DIR` default `<project>/.state`; `RUNS_DIR`, `REPORTS_DIR`.
- `NIGHT_ID` default today's date in Africa/Lagos (`YYYY-MM-DD`).
- `NIM_BASE_URL` `https://integrate.api.nvidia.com/v1`, `NIM_MODEL`
  `nvidia/nemotron-3.5-super-vl-120b-a12b`, `NVIDIA_API_KEY` from env (never logged).
- `DRY_RUN=1`: Saver stages and scans but does not commit/push.

## Scout

Find git repos under `PROJECTS_ROOT` (max depth 4, prune `node_modules`, `.next`, `dist`,
`.venv`, `venv`, `target`, `Scripts`, and any `.git` internals; a folder containing `.git` is a
repo; keep descending into it for nested repos). For each repo collect, read-only:
- branch, detached?, `git status --porcelain=v1 -z` split into modified / deleted / untracked,
  each with file mtime (ISO date);
- ahead/behind vs upstream (`git rev-list --left-right --count @{u}...HEAD`), no fetch;
- local branches with no upstream, and branches ahead of their upstream, with last commit date;
- stashes (`git stash list --format=%gd|%cs|%s`);
- last commit date; remote names + URLs with any `user:token@` credentials stripped.
Output `ScoutResult { nightId, scannedAt, repos: RepoState[] }` to `.state/<night>/scout.json`.
Also mark `needsSnapshot` = dirty || has local-only branch || ahead || has stash.

## Saver

Input: scout.json. Work clone of the backup repo at `.state/backup-work` (create from
`BACKUP_REMOTE`; if the remote has no commits, start an orphan). Check out branch
`snapshot/<night>` (create from remote branch if it exists, else orphan). For every repo with
`needsSnapshot`, write under `<repo-relative-path>/`:
- `files/…` copies of modified + untracked files that pass the secret filter and are not
  ignored (`git check-ignore --no-index -q` is NOT used; use `git check-ignore -q` read-only)
  and are ≤ 5 MB;
- `patches/working.diff` from `git diff HEAD --binary` limited to paths that pass the filter;
- `patches/branch-<name>.patch` from `git format-patch --stdout <upstream>..<branch>` (or the
  last 20 commits when there is no upstream) for each local-only / ahead branch;
- `patches/stash-<n>.patch` from `git stash show -p --include-untracked stash@{n}`;
- `MANIFEST.json`: source path, HEAD sha, branch, what was saved, what was skipped and why.
Then run `gitleaks dir <staging> --no-banner --redact --report-format json --report-path <tmp>`;
remove every file with a finding (patch files included) and record rule id + path in the
manifest. Then `git add -A && git commit` in the work clone with author
`Night Shift <nightshift@localhost>`, and `git push origin snapshot/<night>`. Never touch
`main`. Idempotent: re-running the same night replaces that night's tree and commits only
if something changed. Output `.state/<night>/saver.json`.

## Medic

- `pm2 jlist`: for each process: name, status, restart_time, unstable_restarts, pm_uptime,
  exec cwd (if under SCRIPTS_DIR report only `[Scripts]`). Compare restart counts to the
  previous night's medic.json; flag `crash-loop` when status is `errored`/`waiting restart`
  or restarts grew ≥ 10 since last night, `stopped` when stopped.
- `crontab -l`: parse each job (5 fields + command); find the `>> file` log target; flag
  `stale-cron` when the log's mtime is older than 2 × the job's interval, `failing-cron` when
  the last 50 lines contain error markers (count only: `Error`, `Traceback`, `Cannot `,
  `failed`, `ENOENT`). Never copy log text.
Output `.state/<night>/medic.json`. Restarts nothing.

## Reporter

Writes `runs/<night>.jsonl` (one JSON line per stage: stage, startedAt, finishedAt, status,
durable run id, counts) and `reports/<night>.md` — the Morning Report: a top summary written by
the model from the redacted structured results (no file contents ever reach the model), then
deterministic sections: Uncommitted work, Local-only branches & stashes, Saved tonight (branch
name + counts + skipped-for-secrets list), Jobs needing attention, What Night Shift did NOT do.
If the model call fails, the summary falls back to a deterministic one.

## Omega orchestration (`src/omega.ts`, `src/night.ts`)

- Read the real API from `node_modules/@future-agi/omega-core/dist/*.d.ts` before writing code:
  `OmegaRuntime`, `ProviderRegistry`, `ToolRegistry`, `SkillRegistry`, `tool`,
  `jsonObjectSchema`, `ChatCompletionsCompatibleProvider` (models.d.ts),
  `SqliteDurableRunStore.open(path)` (sqlite.d.ts), `DurableRunController`, `DurableRunWorker`,
  `submitIfAbsent` (runs.d.ts), `AgentSpec` (types.d.ts).
- One `AgentSpec` per agent (scout, saver, medic, reporter), each with exactly one tool that
  calls the matching module and returns a short JSON summary. Instructions tell the model to
  call its tool once and answer with the summary.
- `night.ts`: open `SqliteDurableRunStore` at `.state/.omega/runs.sqlite`; for each stage in
  order `submitIfAbsent` keyed by metadata `{ nightId, stage }` (a duplicate = same nightId+stage
  already `completed`); run a `DurableRunWorker` with `recoverStaleAfterMs` so a run left
  `running` by a killed process is recovered on the next start; skip stages already completed.
  Each module also caches its result file, so a recovered stage does not redo finished work.
- Exit code 0 when all stages completed, 1 otherwise. SIGINT/SIGTERM: let the store keep state.

## Tests

`node --test --import tsx test/` covers: secret-path filter, Scripts guard (path under, equal,
sibling `ScriptsX` not excluded), credential stripping from remote URLs, porcelain -z parsing,
crontab parsing + interval estimate, restart-delta flagging, report rendering with fixtures.
