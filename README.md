# Lantern

Lantern looks after unfinished work on a developer's laptop while they sleep.

Code that was never committed or pushed exists in one place only. Lantern finds it, saves a copy to a backup repository, checks the background jobs, and leaves a report for the morning.

It was built for the WeMakeDevs Night Shift hackathon.

## The five agents

| Agent | Job |
| --- | --- |
| **Scout** | Finds uncommitted files, unpushed branches and stashes in every repository. |
| **Saver** | Checks that work for secrets, then copies it to a backup repository. |
| **Medic** | Looks for crashed, stopped or failing background jobs. It reports them and restarts nothing. |
| **Mender** | Takes one SonarQube issue in Lantern's own code and gives it to Tirion. The fix is merged only when SonarQube passes it. |
| **Reporter** | Makes the Morning Report, a dashboard on one page. |

## The 6-hour shift

1. Scout, Saver, Medic and Mender do a round every 20 minutes, so work created during the night is saved too.
2. Every step is written to a log in `runs/` with its time.
3. If the laptop restarts, run the same command again. The shift continues from the step where it stopped.
4. After 6 hours, Reporter writes `reports/<date>.html`. Open it in a browser. It needs no server and no internet.

If the AI model is unavailable, the backup still runs.


## The first real shift

23 December 2026, on the author's laptop.

- [The Morning Report](https://jadonamite.github.io/NightShift/). The names of projects, files and jobs are replaced.
- [The log](runs/2026-12-23.log), and [the same log with every time in UTC](runs/2026-12-23.jsonl).

The shift ran from 06:50 to 16:58, 31 rounds. The 6 hours without anyone touching it are 10:45:11 to 16:45:11. Before that, two backups failed and were fixed with a restart at 07:45, the internet was down from about 09:05 to 10:26, and the laptop slept from 10:34 to 10:45. At 16:56 the shift was stopped on purpose in the middle of round 31, and carried on with the same command.

## How a code change gets in

Mender is the only agent that changes code, and only Lantern's own.

1. It picks one open issue from SonarQube Cloud.
2. Tirion fixes it in a separate copy of this repository.
3. The type check, the tests and a secret scan must pass.
4. Mender opens a pull request and waits for the SonarQube quality gate.
5. If the gate passes, the fix is merged. If not, the pull request is closed and the fix is thrown away.

## Run it

You need Node 24, git, [gitleaks](https://github.com/gitleaks/gitleaks) 8.30 or later, and an NVIDIA API key in `NVIDIA_API_KEY`. Mender also needs [Tirion](https://tirioncode.com) and the [GitHub CLI](https://cli.github.com), signed in.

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
| `MENDER_REPO` | `jadonamite/NightShift` | The repository Mender may improve. |
| `SONAR_PROJECT` | `jadonamite_NightShift` | Its SonarQube project. |
| `NIGHTSHIFT_ENV_FILE` | | File to read `NVIDIA_API_KEY` from. |

## Safety

- It never changes, fetches or pushes the projects it looks at.
- Files such as `.env` and private keys are skipped. The rest is scanned with gitleaks, and anything that looks like a secret is left out.
- If the secret scan fails, nothing is saved.
- Copies go to a separate branch for each night, never to `main`.
- The AI model that runs the agents sees project names, counts and job names. It does not see your code, file names or logs. Tirion sees only Lantern's own public code.

## Get work back

```bash
git clone -b snapshot/<date> ~/NightShiftBackup.git restored
```

Each repository has its own folder with `files/`, `patches/` and a `MANIFEST.json` that lists what was saved and what was skipped.

## Built with

- [Tirion](https://tirioncode.com) wrote the code, and writes Mender's fixes.
- [Omega](https://www.npmjs.com/package/@future-agi/omega-core) runs the agents and remembers finished steps.
- NVIDIA Nemotron is the AI model.
- gitleaks finds secrets, and [SonarQube Cloud](https://sonarcloud.io/project/overview?id=jadonamite_NightShift) decides if a fix is kept.
- The report uses the open fonts Outfit, Public Sans and Archivo, and Phosphor icons.
- Claude Code was used alongside Tirion.

Licensed under [MIT](LICENSE).
