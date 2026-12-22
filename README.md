# Night Shift

Night Shift looks after unfinished work on a developer's laptop while they sleep.

Code that was never committed or pushed exists in one place only. Night Shift finds it, saves a copy to a backup repository, checks the background jobs, and leaves a report for the morning.

## The four agents

| Agent | Job |
| --- | --- |
| **Scout** | Finds uncommitted files, unpushed branches and stashes in every repository. |
| **Saver** | Checks that work for secrets, then copies it to a backup repository. |
| **Medic** | Looks for crashed, stopped or failing background jobs. It reports them and restarts nothing. |
| **Reporter** | Writes the Morning Report. |

## The 6-hour shift

1. Scout, Saver and Medic do a round every 20 minutes, so work created during the night is saved too.
2. Every step is written to a log in `runs/` with its time.
3. If the laptop restarts, run the same command again. The shift continues from the step where it stopped.
4. After 6 hours, Reporter writes `reports/<date>.md`.

If the AI model is unavailable, the backup still runs.

## Run it

You need Node 24, git, [gitleaks](https://github.com/gitleaks/gitleaks) 8.30 or later, and an NVIDIA API key in `NVIDIA_API_KEY`.

```bash
npm install
DRY_RUN=1 SHIFT_HOURS=0.1 bin/night-shift.sh   # short test, saves nothing
bin/night-shift.sh                             # full 6-hour shift
```

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PROJECTS_ROOT` | `~/Projects` | Folder to look in. Its `Scripts` folder is never opened. |
| `BACKUP_REMOTE` | `~/NightShiftBackup.git` | Where copies are saved. |
| `SHIFT_HOURS` | `6` | Length of the shift. |
| `ROUND_MINUTES` | `20` | Time between rounds. |
| `NIGHTSHIFT_ENV_FILE` | | File to read `NVIDIA_API_KEY` from. |

## Safety

- It never changes, fetches or pushes the repositories it looks at.
- Files such as `.env` and private keys are skipped. The rest is scanned with gitleaks, and anything that looks like a secret is left out.
- If the secret scan fails, nothing is saved.
- Copies go to a separate branch for each night, never to `main`.
- The AI model sees repository names, counts and job names. It does not see code, file names or logs.

## Get work back

```bash
git clone -b snapshot/<date> ~/NightShiftBackup.git restored
```

Each repository has its own folder with `files/`, `patches/` and a `MANIFEST.json` that lists what was saved and what was skipped.

## Built with

- [Tirion](https://tirioncode.com) wrote the code.
- [Omega](https://www.npmjs.com/package/@future-agi/omega-core) runs the agents and remembers finished steps.
- NVIDIA Nemotron is the AI model.
- gitleaks finds secrets, and SonarQube Cloud checks code quality.
- Claude Code was used alongside Tirion.

Licensed under [MIT](LICENSE).
