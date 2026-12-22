import type { ScoutResult } from '../scout.ts';
import type { SaverResult } from '../saver.ts';
import type { MedicResult, MedicFlag } from '../medic.ts';
import type { MenderResult } from '../mender.ts';
import type { ShiftInfo } from '../reporter.ts';
import type { Page, PageSection, PageRow, Tone } from './types.ts';
import {
  plural,
  changedCount,
  oldestChange,
  daysBetween,
  unpushed,
  dayMonth,
  clock,
  fixRow,
} from './facts.ts';

function section(key: string, label: string, note: string, rows: PageRow[], empty: string, value = rows.length): PageSection {
  return { key, value, label, note, rows, empty };
}

function row(name: string, meta: string, ...tags: { text: string; tone: Tone }[]): PageRow {
  return { name, meta, tags };
}

function tag(text: string, tone: Tone = 'plain'): { text: string; tone: Tone } {
  return { text, tone };
}

const MEDIC_FLAG_TAGS: Record<MedicFlag, { text: string; tone: Tone }> = {
  'failing-cron': { text: 'Failing', tone: 'red' },
  'crash-loop': { text: 'Crashing', tone: 'red' },
  stopped: { text: 'Stopped', tone: 'gold' },
  'stale-cron': { text: 'Not run lately', tone: 'gold' },
  'pm2-unavailable': { text: 'Not checked', tone: 'plain' },
  'crontab-unavailable': { text: 'Not checked', tone: 'plain' },
};

export function buildPages(
  input: { scout: ScoutResult | null; saver: SaverResult | null; medic: MedicResult | null; menders: MenderResult[]; shift?: ShiftInfo },
  now: Date
): Page[] {
  const { scout, saver, medic, menders, shift } = input;

  // Page 1: Projects
  const projectsPage = ((): Page => {
    if (!scout) {
      return {
        key: 'projects',
        label: 'Projects',
        icon: 'folder',
        title: 'Projects',
        subtitle: 'Every project folder Scout looked at',
        search: 'Project name',
        sections: [
          section('unfinished', 'Unfinished', 'Work not saved elsewhere', [], 'Nothing is unfinished.'),
          section('clean', 'Clean', 'Nothing waiting', [], 'No clean projects.'),
          section('stashes', 'With stashes', 'Changes put aside', [], 'No stashes.'),
        ],
      };
    }

    const repos = scout.repos;
    const unfinishedRepos = repos.filter((r) => r.needsSnapshot);
    const cleanRepos = repos.filter((r) => !r.needsSnapshot);

    const unfinishedRows: PageRow[] = unfinishedRepos
      .map((repo) => {
        const changes = changedCount(repo);
        const branches = unpushed(repo);
        const oldest = oldestChange(repo);
        const metaParts = [`${changes} changed`];
        if (branches.length > 0) {
          metaParts.push(`${plural(branches.length, 'branch', 'branches')} never pushed`);
        }
        if (oldest) {
          metaParts.push(`oldest ${dayMonth(oldest)}`);
        }
        const tags: { text: string; tone: Tone }[] = [];
        if (oldest && daysBetween(oldest, now) > 14) {
          tags.push(tag(`Waiting ${daysBetween(oldest, now)} days`, 'gold'));
        }
        if (repo.remotes.length === 0) {
          tags.push(tag('No remote', 'plain'));
        }
        return row(repo.path, metaParts.join(' · '), ...tags);
      })
      .sort((a, b) => {
        const aRepo = unfinishedRepos.find((r) => r.path === a.name);
        const bRepo = unfinishedRepos.find((r) => r.path === b.name);
        return (bRepo ? changedCount(bRepo) : 0) - (aRepo ? changedCount(aRepo) : 0);
      });

    const cleanRows: PageRow[] = cleanRepos.map((repo) => {
      const meta = repo.lastCommitDate ? `last commit ${dayMonth(repo.lastCommitDate)}` : 'no commits yet';
      return row(repo.path, meta);
    });

    const stashRows: PageRow[] = repos
      .filter((r) => r.stashes.length > 0)
      .map((repo) => row(repo.path, plural(repo.stashes.length, 'stash', 'stashes')));

    return {
      key: 'projects',
      label: 'Projects',
      icon: 'folder',
      title: 'Projects',
      subtitle: 'Every project folder Scout looked at',
      search: 'Project name',
      sections: [
        section('unfinished', 'Unfinished', 'Work not saved elsewhere', unfinishedRows, 'Nothing is unfinished.'),
        section('clean', 'Clean', 'Nothing waiting', cleanRows, 'No clean projects.'),
        section('stashes', 'With stashes', 'Changes put aside', stashRows, 'No stashes.'),
      ],
    };
  })();

  // Page 2: Backup
  const backupPage = ((): Page => {
    if (!saver) {
      return {
        key: 'backup',
        label: 'Backup',
        icon: 'archive',
        title: 'Backup',
        subtitle: 'What Saver copied and what it left out',
        search: 'Project or file',
        sections: [
          section('saved', 'Projects saved', 'In the backup', [], 'Nothing was saved.'),
          section('skipped', 'Kept out', 'Not in the backup', [], 'Nothing was kept out.'),
          section('patches', 'With patches', 'Commits and stashes', [], 'No patches.'),
        ],
      };
    }

    const savedRepos = saver.repos.filter((r) => r.files > 0 || r.patches > 0);
    const savedRows: PageRow[] = savedRepos.map((repo) =>
      row(repo.path, `${plural(repo.files, 'file', 'files')} · ${plural(repo.patches, 'patch', 'patches')}`)
    );

    const allSkipped = saver.repos.flatMap((repo) =>
      repo.skipped.map((s) => ({ project: repo.path, path: s.path, reason: s.reason }))
    );
    const skippedRows: PageRow[] = allSkipped.map((s) => {
      const reasonLower = s.reason.toLowerCase();
      const tags = reasonLower.includes('secret') ? [tag('Possible secret', 'red')] : [tag('Left out', 'plain')];
      return row(`${s.project} · ${s.path}`, s.reason, ...tags);
    });

    const patchRepos = saver.repos.filter((r) => r.patches > 0);
    const patchRows: PageRow[] = patchRepos.map((repo) =>
      row(repo.path, `${plural(repo.files, 'file', 'files')} · ${plural(repo.patches, 'patch', 'patches')}`)
    );

    return {
      key: 'backup',
      label: 'Backup',
      icon: 'archive',
      title: 'Backup',
      subtitle: 'What Saver copied and what it left out',
      search: 'Project or file',
      sections: [
        section('saved', 'Projects saved', 'In the backup', savedRows, 'Nothing was saved.'),
        section('skipped', 'Kept out', 'Not in the backup', skippedRows, 'Nothing was kept out.'),
        section('patches', 'With patches', 'Commits and stashes', patchRows, 'No patches.'),
      ],
    };
  })();

  // Page 3: Jobs
  const jobsPage = ((): Page => {
    if (!medic) {
      return {
        key: 'jobs',
        label: 'Jobs',
        icon: 'heartbeat',
        title: 'Jobs',
        subtitle: 'Background jobs Medic checked',
        search: 'Job name',
        sections: [
          section('need-look', 'Need a look', 'Reported, not touched', [], 'Every job looks fine.'),
          section('running', 'Running', 'Background programs', [], 'No background programs.'),
          section('scheduled', 'Scheduled', 'Cron jobs', [], 'No scheduled jobs.'),
        ],
      };
    }

    const needLookRows: PageRow[] = medic.findings.map((f) => {
      const flagTag = MEDIC_FLAG_TAGS[f.flag];
      return row(f.subject, f.detail, flagTag);
    });

    const runningRows: PageRow[] = medic.processes.map((p) =>
      row(p.name, `${p.status}, ${plural(p.restarts, 'restart', 'restarts')}`)
    );

    const scheduledRows: PageRow[] = medic.jobs.map((j) => row(j.label, j.schedule));

    return {
      key: 'jobs',
      label: 'Jobs',
      icon: 'heartbeat',
      title: 'Jobs',
      subtitle: 'Background jobs Medic checked',
      search: 'Job name',
      sections: [
        section('need-look', 'Need a look', 'Reported, not touched', needLookRows, 'Every job looks fine.'),
        section('running', 'Running', 'Background programs', runningRows, 'No background programs.'),
        section('scheduled', 'Scheduled', 'Cron jobs', scheduledRows, 'No scheduled jobs.'),
      ],
    };
  })();

  // Page 4: Shift
  const shiftPage = ((): Page => {
    if (!shift) {
      return {
        key: 'shift',
        label: 'The shift',
        icon: 'clock',
        title: 'The shift',
        subtitle: 'No shift recorded',
        search: 'Round',
        sections: [
          section('rounds', 'Rounds', 'One every 20 minutes', [], 'No rounds yet.'),
          section('restarts', 'Restarts', 'Stopped and carried on', [], 'The shift was never interrupted.'),
        ],
      };
    }

    const roundsRows: PageRow[] = [...shift.rounds]
      .sort((a, b) => b.round - a.round)
      .map((r) => {
        const tags: { text: string; tone: Tone }[] = [];
        if (r.snapshotChanged) tags.push(tag('New snapshot', 'gold'));
        if (r.fixed > 0) tags.push(tag('Fix merged', 'gold'));
        for (const failed of r.failed) {
          tags.push(tag(`${failed.charAt(0).toUpperCase()}${failed.slice(1)} failed`, 'red'));
        }
        return row(
          `Round ${r.round}`,
          `${clock(r.startedAt)} · ${plural(r.files, 'file', 'files')} · ${plural(r.patches, 'patch', 'patches')} · ${plural(r.findings, 'warning', 'warnings')}`,
          ...tags
        );
      });

    const restartsRows: PageRow[] =
      shift.resumes > 0
        ? [row('Carried on where it stopped', plural(shift.resumes, 'restart', 'restarts'))]
        : [];

    return {
      key: 'shift',
      label: 'The shift',
      icon: 'clock',
      title: 'The shift',
      subtitle: `${clock(shift.startedAt)} to ${clock(shift.endedAt)}`,
      search: 'Round',
      sections: [
        section('rounds', 'Rounds', 'One every 20 minutes', roundsRows, 'No rounds yet.'),
        section('restarts', 'Restarts', 'Stopped and carried on', restartsRows, 'The shift was never interrupted.', shift.resumes),
      ],
    };
  })();

  // Page 5: Fixes
  const fixesPage = ((): Page => {
    const lastMender = menders[menders.length - 1];
    const openIssues = lastMender ? (lastMender.outcome === 'merged' ? lastMender.openIssues - 1 : lastMender.openIssues) : 0;

    const mergedRows: PageRow[] = menders
      .filter((m) => m.outcome === 'merged')
      .map((m) => {
        const fr = fixRow(m);
        return row(fr.name, fr.meta);
      });

    const thrownRows: PageRow[] = menders
      .filter((m) => m.outcome === 'rejected' || m.outcome === 'no-change')
      .map((m) => {
        const fr = fixRow(m);
        return row(fr.name, fr.meta);
      });

    return {
      key: 'fixes',
      label: 'Code fixes',
      icon: 'wrench',
      title: 'Code fixes',
      subtitle: 'Written by Tirion, kept only after SonarQube passed them',
      search: 'File',
      sections: [
        section('merged', 'Merged', 'Passed the gate', mergedRows, 'No fix was merged.'),
        section('thrown', 'Thrown away', 'Did not pass', thrownRows, 'No fix was thrown away.'),
        section('open', 'Still open', 'Left for the next nights', [], 'The list is on the SonarQube project page.', Math.max(0, openIssues)),
      ],
    };
  })();

  return [projectsPage, backupPage, jobsPage, shiftPage, fixesPage];
}