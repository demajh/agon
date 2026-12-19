#!/usr/bin/env node
// How often the anchored outcome check overrules the judge, in both directions, by period, with
// every dated change to the judge beside the period it falls in.
//
//   node scripts/judge-overrules.mjs ./agon-out                       # every run_* under an output directory
//   node scripts/judge-overrules.mjs ./agon-out --by week             # month (default), week or day
//   node scripts/judge-overrules.mjs ./agon-out --min-satisfaction 4  # one fixed reading of "judge passed"
//   node scripts/judge-overrules.mjs ./agon-out --changes my-changes.jsonl   # your own dated changes, added
//   node scripts/judge-overrules.mjs ./agon-out --no-repo-changes         # without docs/judge-changes.jsonl
//   node scripts/judge-overrules.mjs ./agon-out --json
//   node scripts/judge-overrules.mjs --check-changes                  # the change log against git
//
// Reads `run.json` and `sessions.jsonl` as the JSONL sink wrote them and counts the same sessions
// as scripts/judge-vs-outcome.mjs: anchored criterion, an outcome, a judgement; runs with a
// scripted judge (`fake/...`) are listed and not counted. See docs/judge-overrules.md.
//
// One reading of "judge passed" is applied to every period, so a moved threshold cannot change a
// count between two rows of one table. The threshold's own effect is the second table: the same
// sessions read at each satisfaction floor. Needs only Node (and git for --check-changes).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRunDirs, wilson } from './judge-vs-outcome.mjs';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** The dated record of changes to the judge in this repository. */
export const REPO_CHANGES = join(REPO_ROOT, 'docs', 'judge-changes.jsonl');

/** Every commit that touches this file must be in the change log (`--check-changes`). */
export const JUDGE_SOURCE = 'packages/engine/src/session/judge.ts';

export const CHANGE_KINDS = ['prompt', 'input', 'schema', 'model', 'threshold'];

const ANCHORED = new Set(['event', 'url', 'text', 'check']);
const PERIODS = new Set(['month', 'week', 'day']);

/** The satisfaction floors of the second table; 0 is the judge's own `success: true` alone. */
export const FLOORS = [0, 2, 3, 4, 5];

function usage(message) {
  process.stderr.write(
    `${message}\nusage: node scripts/judge-overrules.mjs <run dir | output dir>... [--by month|week|day] [--min-satisfaction <1-5>] [--changes <file.jsonl>]... [--no-repo-changes] [--json]\n       node scripts/judge-overrules.mjs --check-changes [--changes <file.jsonl>]...\n`,
  );
  process.exit(1);
}

function readJsonl(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

/** The period a timestamp falls in (UTC). A week is named by its Monday. */
export function periodOf(timestamp, by = 'month') {
  if (typeof timestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(timestamp)) return 'unknown';
  const day = timestamp.slice(0, 10);
  if (by === 'day') return day;
  if (by === 'month') return day.slice(0, 7);
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return 'unknown';
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return `week of ${date.toISOString().slice(0, 10)}`;
}

/** Change rows from a JSONL file: `date` (YYYY-MM-DD), `kind`, `what`, and `commit` when there is one. */
export function readChanges(file) {
  return readJsonl(file).map((row, index) => {
    const where = `${file} line ${index + 1}`;
    if (typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date))
      throw new Error(`${where}: date must be YYYY-MM-DD`);
    if (!CHANGE_KINDS.includes(row.kind))
      throw new Error(`${where}: kind must be one of ${CHANGE_KINDS.join(', ')}`);
    if (typeof row.what !== 'string' || row.what.trim() === '')
      throw new Error(`${where}: what is missing`);
    return {
      date: row.date,
      kind: row.kind,
      commit: typeof row.commit === 'string' ? row.commit : null,
      what: row.what,
      source: 'log',
    };
  });
}

function emptyCell() {
  return {
    judged: 0,
    judgePassed: 0,
    passedOutcomeFailed: 0,
    judgeFailed: 0,
    failedOutcomePassed: 0,
  };
}

function tally(cell, session, floor) {
  const passed = session.judgeSuccess && session.satisfaction >= floor;
  cell.judged += 1;
  if (passed) {
    cell.judgePassed += 1;
    if (!session.outcomePassed) cell.passedOutcomeFailed += 1;
  } else {
    cell.judgeFailed += 1;
    if (session.outcomePassed) cell.failedOutcomePassed += 1;
  }
}

/** One run: its judge model and the sessions that carry both verdicts. */
export function readRun(runDir) {
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  const file = join(runDir, 'sessions.jsonl');
  const rows = existsSync(file) ? readJsonl(file) : [];
  const successType = new Map(
    (run.config?.scenarios ?? []).map((scenario) => [scenario.id, scenario.success?.type]),
  );
  const judgeModel = run.config?.defaults?.judgeModel ?? run.config?.defaults?.model ?? null;
  const leftOut = { judgeDecided: 0, noOutcome: 0, notJudged: 0 };
  const sessions = [];
  for (const s of rows) {
    if (!ANCHORED.has(successType.get(s.scenarioId))) leftOut.judgeDecided += 1;
    else if (s.outcome === undefined) leftOut.noOutcome += 1;
    else if (s.judgement === undefined) leftOut.notJudged += 1;
    else
      sessions.push({
        id: s.id,
        runId: run.id,
        at: s.startedAt ?? run.startedAt ?? null,
        outcome: s.outcome,
        outcomeReason: s.outcomeReason ?? null,
        outcomePassed: s.outcome === 'success',
        judgeSuccess: s.judgement.success === true,
        satisfaction: s.judgement.satisfaction,
        confidence: s.judgement.confidence,
        summary: s.judgement.summary,
      });
  }
  return {
    runId: run.id,
    runDir,
    startedAt: typeof run.startedAt === 'string' ? run.startedAt : null,
    judgeModel,
    scriptedJudge: typeof judgeModel === 'string' && judgeModel.startsWith('fake/'),
    sessionsRead: rows.length,
    leftOut,
    sessions,
  };
}

function share(k, n) {
  return { k, n, rate: n === 0 ? null : k / n, interval95: wilson(k, n) };
}

/** The report as data. `floor` (1-5) fixes "judge passed" for the period table; 0 is `success: true`. */
export function report(dirs, { by = 'month', floor = 0, changes = [] } = {}) {
  const seen = new Set();
  const runs = [];
  for (const dir of dirs) {
    for (const runDir of resolveRunDirs(dir)) {
      if (seen.has(runDir)) continue;
      seen.add(runDir);
      runs.push(readRun(runDir));
    }
  }
  runs.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
  const counted = runs.filter((r) => !r.scriptedJudge);

  // A judge model that differs from the counted run before it is a change the runs themselves date.
  const derived = [];
  for (let i = 1; i < counted.length; i++) {
    const before = counted[i - 1];
    const run = counted[i];
    if (run.judgeModel !== before.judgeModel && run.startedAt !== null)
      derived.push({
        date: run.startedAt.slice(0, 10),
        kind: 'model',
        commit: null,
        what: `judge model ${before.judgeModel ?? 'unknown'} -> ${run.judgeModel ?? 'unknown'} (run.json of ${run.runId}; the run before it was ${before.runId})`,
        source: 'runs',
      });
  }
  const allChanges = [...changes, ...derived]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((change, index) => ({
      id: `c${index + 1}`,
      period: periodOf(change.date, by),
      ...change,
    }));

  const periods = new Map();
  const period = (name) => {
    if (!periods.has(name))
      periods.set(name, {
        period: name,
        runsCounted: 0,
        runsScripted: 0,
        judgeModels: new Set(),
        ...emptyCell(),
        changes: [],
      });
    return periods.get(name);
  };
  for (const change of allChanges) period(change.period).changes.push(change.id);
  for (const run of runs) {
    const row = period(periodOf(run.startedAt, by));
    if (run.scriptedJudge) row.runsScripted += 1;
    else {
      row.runsCounted += 1;
      if (run.judgeModel !== null) row.judgeModels.add(run.judgeModel);
    }
  }
  const total = emptyCell();
  const floors = FLOORS.map((f) => ({ floor: f, ...emptyCell() }));
  const overruled = [];
  const leftOut = { judgeDecided: 0, noOutcome: 0, notJudged: 0 };
  for (const run of counted) {
    for (const key of Object.keys(leftOut)) leftOut[key] += run.leftOut[key];
    for (const session of run.sessions) {
      tally(period(periodOf(session.at, by)), session, floor);
      tally(total, session, floor);
      for (const cell of floors) tally(cell, session, cell.floor);
      const passed = session.judgeSuccess && session.satisfaction >= floor;
      if (passed !== session.outcomePassed)
        overruled.push({
          period: periodOf(session.at, by),
          direction: passed ? 'judge passed, outcome failed' : 'judge failed, outcome passed',
          sessionId: session.id,
          runId: session.runId,
          outcome: session.outcome,
          outcomeReason: session.outcomeReason,
          judgeSuccess: session.judgeSuccess,
          satisfaction: session.satisfaction,
          confidence: session.confidence,
          summary: session.summary,
        });
    }
  }
  const name = (p) => (p === 'unknown' ? '￿' : p.replace('week of ', ''));
  const rows = [...periods.values()]
    .sort((a, b) => name(a.period).localeCompare(name(b.period)))
    .map((row) => ({ ...row, judgeModels: [...row.judgeModels].sort() }));
  const overrules = total.passedOutcomeFailed + total.failedOutcomePassed;
  return {
    by,
    judgePassed: floor > 0 ? `judge success and satisfaction >= ${floor}` : 'judge success',
    runsRead: runs.length,
    runsCounted: counted.length,
    runsExcludedScriptedJudge: runs.length - counted.length,
    periods: rows,
    total,
    passedOutcomeFailed: share(total.passedOutcomeFailed, total.judgePassed),
    failedOutcomePassed: share(total.failedOutcomePassed, total.judgeFailed),
    overruled: share(overrules, total.judged),
    dominant:
      overrules === 0
        ? null
        : total.passedOutcomeFailed === total.failedOutcomePassed
          ? 'tied'
          : total.passedOutcomeFailed > total.failedOutcomePassed
            ? 'judge passed, outcome failed'
            : 'judge failed, outcome passed',
    floors,
    changes: allChanges,
    leftOut,
    overruledSessions: overruled,
    runs: runs.map(({ sessions, ...run }) => ({ ...run, sessionsCounted: sessions.length })),
  };
}

function table(rows) {
  const widths = rows[0].map((_, col) => Math.max(...rows.map((row) => String(row[col]).length)));
  return rows
    .map((row) =>
      row
        .map((cell, col) => String(cell).padEnd(widths[col]))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

const pct = (x) => `${(x * 100).toFixed(1)}%`;
const of = (k, n) => `${k} of ${n}`;

function rate(label, s) {
  if (s.n === 0) return `${label}: undefined (0 of 0)`;
  return `${label}: ${of(s.k, s.n)} (${pct(s.rate)}, 95% Wilson interval ${pct(s.interval95.low)}–${pct(s.interval95.high)})`;
}

export function render(r) {
  const lines = [
    `judge overruled by the anchored outcome check · by ${r.by} · judge passed = ${r.judgePassed} · ${r.runsRead} run(s) read, ${r.runsCounted} counted`,
    '',
    table([
      [
        'period',
        'runs',
        'judge model',
        'judged',
        'judge passed, outcome failed',
        'judge failed, outcome passed',
        'changes',
      ],
      ...r.periods.map((p) => [
        p.period,
        p.runsScripted > 0 ? `${p.runsCounted} (+${p.runsScripted} scripted)` : p.runsCounted,
        p.judgeModels.join(', ') || '-',
        p.judged,
        of(p.passedOutcomeFailed, p.judgePassed),
        of(p.failedOutcomePassed, p.judgeFailed),
        p.changes.join(' ') || '-',
      ]),
      [
        'total',
        r.runsExcludedScriptedJudge > 0
          ? `${r.runsCounted} (+${r.runsExcludedScriptedJudge} scripted)`
          : r.runsCounted,
        '',
        r.total.judged,
        of(r.total.passedOutcomeFailed, r.total.judgePassed),
        of(r.total.failedOutcomePassed, r.total.judgeFailed),
        '',
      ],
    ]),
    '',
    'each cell is overruled of judged that way: "2 of 9" is 9 sessions the judge passed, 2 of them failed by the outcome check',
    '',
  ];
  if (r.changes.length === 0) lines.push('changes to the judge: none given');
  else
    lines.push(
      'changes to the judge, by date',
      table(
        r.changes.map((c) => [
          c.id,
          c.date,
          c.kind,
          c.commit ?? (c.source === 'runs' ? '(runs)' : '-'),
          c.what,
        ]),
      ),
    );
  lines.push(
    '',
    'the same counted sessions at each satisfaction floor, all periods',
    table([
      ['judge passed =', 'judge passed, outcome failed', 'judge failed, outcome passed'],
      ...r.floors.map((f) => [
        f.floor === 0 ? 'success' : `success and satisfaction >= ${f.floor}`,
        of(f.passedOutcomeFailed, f.judgePassed),
        of(f.failedOutcomePassed, f.judgeFailed),
      ]),
    ]),
    '',
    rate('overruled either way', r.overruled),
    rate('judge passed, outcome failed', r.passedOutcomeFailed),
    rate('judge failed, outcome passed', r.failedOutcomePassed),
  );
  if (r.total.judged === 0)
    lines.push(
      'No sample: no counted session carries a judgement beside an anchored outcome. Neither direction dominates an empty set.',
    );
  else if (r.dominant === null)
    lines.push('The outcome check overruled the judge on no counted session.');
  else if (r.dominant === 'tied')
    lines.push(`The two directions are tied at ${r.total.passedOutcomeFailed} session(s) each.`);
  else
    lines.push(
      `By count the larger direction is "${r.dominant}" (${r.total.passedOutcomeFailed} against ${r.total.failedOutcomePassed}). The two have different denominators; read both lines.`,
    );
  const skipped = [];
  if (r.leftOut.judgeDecided > 0)
    skipped.push(`${r.leftOut.judgeDecided} in scenarios where the judge decides the outcome`);
  if (r.leftOut.noOutcome > 0) skipped.push(`${r.leftOut.noOutcome} without an outcome`);
  if (r.leftOut.notJudged > 0) skipped.push(`${r.leftOut.notJudged} without a judgement`);
  if (skipped.length > 0) lines.push(`sessions of counted runs left out: ${skipped.join(', ')}`);
  for (const s of r.overruledSessions)
    lines.push(
      `  ${s.period}  ${s.direction}  ${s.sessionId}: outcome ${s.outcome}${s.outcomeReason ? ` (${s.outcomeReason})` : ''}; judge success ${s.judgeSuccess}, satisfaction ${s.satisfaction}/5, confidence ${s.confidence}: ${s.summary}`,
    );
  return lines.join('\n');
}

/**
 * Compares the change log with git: every commit that touches the judge's source must be a row.
 * Returns the commits and the ones the log lacks; throws when git cannot answer.
 */
export function checkChanges(changes, root = REPO_ROOT) {
  const out = execFileSync(
    'git',
    ['log', '--follow', '--date=short', '--format=%H %ad %s', '--', JUDGE_SOURCE],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const commits = out
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const [hash, date, ...subject] = line.split(' ');
      return { hash, date, subject: subject.join(' ') };
    });
  if (commits.length === 0) throw new Error(`git lists no commit for ${JUDGE_SOURCE}`);
  const listed = (c) =>
    changes.some(
      (row) => row.commit !== null && row.commit.length >= 7 && c.hash.startsWith(row.commit),
    );
  return {
    commits: commits.map((c) => ({ ...c, listed: listed(c) })),
    missing: commits.filter((c) => !listed(c)),
    wrongDate: commits.filter((c) =>
      changes.some(
        (row) => row.commit !== null && c.hash.startsWith(row.commit) && row.date !== c.date,
      ),
    ),
  };
}

function main(argv) {
  const dirs = [];
  const changeFiles = [];
  let json = false;
  let check = false;
  let repoChanges = true;
  let by = 'month';
  let floor = 0;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--check-changes') check = true;
    else if (arg === '--no-repo-changes') repoChanges = false;
    else if (arg === '--by') {
      by = argv[++i];
      if (!PERIODS.has(by)) usage('--by takes month, week or day');
    } else if (arg === '--min-satisfaction') {
      floor = Number(argv[++i]);
      if (!Number.isInteger(floor) || floor < 1 || floor > 5)
        usage('--min-satisfaction takes an integer from 1 to 5');
    } else if (arg === '--changes') {
      if (argv[i + 1] === undefined) usage('--changes takes a file');
      changeFiles.push(argv[++i]);
    } else if (arg.startsWith('--')) usage(`unknown option ${arg}`);
    else dirs.push(arg);
  }
  let changes;
  try {
    changes = [...(repoChanges ? [REPO_CHANGES] : []), ...changeFiles].flatMap((file) =>
      readChanges(file),
    );
  } catch (error) {
    usage(error instanceof Error ? error.message : String(error));
  }
  if (check) {
    let result;
    try {
      result = checkChanges(changes);
    } catch (error) {
      process.stderr.write(
        `cannot check: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}\n`,
      );
      process.exit(2);
    }
    for (const c of result.commits)
      process.stdout.write(
        `${c.hash.slice(0, 7)}  ${c.date}  ${c.listed ? 'listed ' : 'MISSING'}  ${c.subject}\n`,
      );
    for (const c of result.wrongDate)
      process.stdout.write(
        `${c.hash.slice(0, 7)} is dated ${c.date} by git and differently in the log\n`,
      );
    const bad = result.missing.length + result.wrongDate.length;
    process.stdout.write(
      bad === 0
        ? `every commit that touches ${JUDGE_SOURCE} is in the change log with git's date\n`
        : `${result.missing.length} commit(s) missing from the change log, ${result.wrongDate.length} with another date\n`,
    );
    process.exit(bad === 0 ? 0 : 1);
  }
  if (dirs.length === 0) usage('missing run or output directory');
  let result;
  try {
    result = report(dirs, { by, floor, changes });
  } catch (error) {
    usage(error instanceof Error ? error.message : String(error));
  }
  process.stdout.write(`${json ? JSON.stringify(result, null, 2) : render(result)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2));
