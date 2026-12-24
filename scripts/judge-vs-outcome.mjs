#!/usr/bin/env node
// How often the anchored outcome check fails a session the judge rated high.
//
//   node scripts/judge-vs-outcome.mjs ./agon-out                    # every run_* under an output directory
//   node scripts/judge-vs-outcome.mjs ./agon-out/run_abc123 ./other # run directories and output directories mix
//   node scripts/judge-vs-outcome.mjs ./agon-out --min-satisfaction 4
//   node scripts/judge-vs-outcome.mjs ./agon-out --json
//
// Reads `run.json` and `sessions.jsonl` as the JSONL sink wrote them (see docs/judge-vs-outcome.md).
// A session counts when three things hold: its scenario's success criterion is anchored (`event`,
// `url`, `text` or `check`, so the outcome was not decided by the judge), it reached an outcome, and
// it carries a judgement. "Rated high" is the judge's own `success: true`, optionally with a
// satisfaction floor. The disagreement count is the rated-high sessions whose outcome is anything
// other than `success`. Runs whose judge was the offline fake (`fake/...`) are listed and left out
// of the total: a scripted judge measures nothing. Needs only Node.
//
// A run directory that also holds `judge-arms.jsonl` (written by scripts/blind-judge.mjs: each
// session judged twice, once with the `SESSION ENDED` trailer and once without) gets a second
// table with the same count for each arm side by side, and the number of sessions whose verdict
// the trailer moved.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ANCHORED = new Set(['event', 'url', 'text', 'check']);

/** Written by scripts/blind-judge.mjs beside `sessions.jsonl`: both judgements of a session on one row. */
const ARMS_FILE = 'judge-arms.jsonl';
const ARMS = ['informed', 'blind'];

/** Below this many rated-high sessions the output says the sample is small. */
export const SMALL_SAMPLE = 30;

function usage(message) {
  process.stderr.write(
    `${message}\nusage: node scripts/judge-vs-outcome.mjs <run dir | output dir>... [--min-satisfaction <1-5>] [--json]\n`,
  );
  process.exit(1);
}

/** A run directory as given, or every `run_*` directory under an output directory, by name. */
export function resolveRunDirs(dir) {
  const root = resolve(dir);
  if (existsSync(join(root, 'run.json'))) return [root];
  const runs = existsSync(root)
    ? readdirSync(root)
        .filter((name) => name.startsWith('run_') && existsSync(join(root, name, 'run.json')))
        .sort()
        .map((name) => join(root, name))
    : [];
  if (runs.length === 0) throw new Error(`no run.json in ${root} or in a run_* directory under it`);
  return runs;
}

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

/** The 95% Wilson score interval for k of n, or null over an empty set. */
export function wilson(k, n) {
  if (n === 0) return null;
  const z = 1.959964;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

function emptyCounts() {
  return {
    sessions: 0,
    judgeDecided: 0,
    noOutcome: 0,
    anchoredOutcome: 0,
    notJudged: 0,
    judged: 0,
    judgeHigh: 0,
    judgeHighOutcomeFailed: 0,
    judgeLow: 0,
    judgeLowOutcomePassed: 0,
  };
}

function add(into, from) {
  for (const key of Object.keys(into)) into[key] += from[key];
  return into;
}

const emptyArm = () => ({
  judgeHigh: 0,
  judgeHighOutcomeFailed: 0,
  judgeLow: 0,
  judgeLowOutcomePassed: 0,
});

function emptyArms() {
  return {
    judgedTwice: 0,
    outcomeFailed: 0,
    informed: emptyArm(),
    blind: emptyArm(),
    moved: 0,
    highOnlyBlind: 0,
    highOnlyInformed: 0,
    rowCompared: 0,
    rowSame: 0,
  };
}

function addArms(into, from) {
  for (const key of Object.keys(into)) {
    if (typeof into[key] === 'number') into[key] += from[key];
    else add(into[key], from[key]);
  }
  return into;
}

/**
 * The two arms of one run from its `judge-arms.jsonl`, or null when the run has none. A session
 * counts under the same rule as the main table (anchored criterion, an outcome) and needs both
 * judgements on its row; the last row of a session wins. `moved` is the sessions rated high in one
 * arm and not in the other. `rowSame` of `rowCompared` is how often the informed re-judgement and
 * the judgement the run itself stored agree on success.
 */
function countArms(runDir, sessions, successType, minSatisfaction) {
  const file = join(runDir, ARMS_FILE);
  if (!existsSync(file)) return null;
  const rows = new Map(readJsonl(file).map((row) => [row.sessionId, row]));
  const counts = emptyArms();
  const models = new Set();
  const moved = [];
  const isHigh = (j) => j.success === true && j.satisfaction >= minSatisfaction;
  for (const s of sessions) {
    const row = rows.get(s.id);
    if (row?.informed?.judgement === undefined || row?.blind?.judgement === undefined) continue;
    if (!ANCHORED.has(successType.get(s.scenarioId)) || s.outcome === undefined) continue;
    models.add(row.judgeModel);
    counts.judgedTwice += 1;
    const passed = s.outcome === 'success';
    if (!passed) counts.outcomeFailed += 1;
    const high = {};
    for (const arm of ARMS) {
      high[arm] = isHigh(row[arm].judgement);
      if (high[arm]) {
        counts[arm].judgeHigh += 1;
        if (!passed) counts[arm].judgeHighOutcomeFailed += 1;
      } else {
        counts[arm].judgeLow += 1;
        if (passed) counts[arm].judgeLowOutcomePassed += 1;
      }
    }
    if (high.informed !== high.blind) {
      counts.moved += 1;
      counts[high.blind ? 'highOnlyBlind' : 'highOnlyInformed'] += 1;
      moved.push({
        sessionId: s.id,
        outcome: s.outcome,
        outcomeReason: s.outcomeReason ?? null,
        ratedHighBy: high.blind ? 'blind' : 'informed',
        informedSummary: row.informed.judgement.summary,
        blindSummary: row.blind.judgement.summary,
      });
    }
    if (s.judgement !== undefined) {
      counts.rowCompared += 1;
      if (s.judgement.success === row.informed.judgement.success) counts.rowSame += 1;
    }
  }
  const judgeModel = [...models].sort().join(', ') || null;
  return {
    judgeModel,
    scriptedJudge: [...models].some((m) => typeof m === 'string' && m.startsWith('fake/')),
    counts,
    moved,
  };
}

/** One run's counts. `minSatisfaction` (1-5) narrows "rated high"; 0 leaves it at `success: true`. */
export function countRun(runDir, minSatisfaction = 0) {
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  const sessions = readJsonl(join(runDir, 'sessions.jsonl'));
  const successType = new Map(
    (run.config?.scenarios ?? []).map((scenario) => [scenario.id, scenario.success?.type]),
  );
  const judgeModel = run.config?.defaults?.judgeModel ?? run.config?.defaults?.model ?? null;
  const counts = emptyCounts();
  const disagreements = [];
  for (const s of sessions) {
    counts.sessions += 1;
    if (!ANCHORED.has(successType.get(s.scenarioId))) {
      counts.judgeDecided += 1;
      continue;
    }
    if (s.outcome === undefined) {
      counts.noOutcome += 1;
      continue;
    }
    counts.anchoredOutcome += 1;
    if (s.judgement === undefined) {
      counts.notJudged += 1;
      continue;
    }
    counts.judged += 1;
    const high = s.judgement.success === true && s.judgement.satisfaction >= minSatisfaction;
    if (high) {
      counts.judgeHigh += 1;
      if (s.outcome !== 'success') {
        counts.judgeHighOutcomeFailed += 1;
        disagreements.push({
          sessionId: s.id,
          outcome: s.outcome,
          outcomeReason: s.outcomeReason ?? null,
          satisfaction: s.judgement.satisfaction,
          confidence: s.judgement.confidence,
          summary: s.judgement.summary,
        });
      }
    } else {
      counts.judgeLow += 1;
      if (s.outcome === 'success') counts.judgeLowOutcomePassed += 1;
    }
  }
  return {
    runId: run.id,
    runDir,
    experiment: run.config?.name ?? null,
    date: typeof run.startedAt === 'string' ? run.startedAt.slice(0, 10) : null,
    judgeModel,
    scriptedJudge: typeof judgeModel === 'string' && judgeModel.startsWith('fake/'),
    counts,
    disagreements,
    arms: countArms(runDir, sessions, successType, minSatisfaction),
  };
}

function armRate(arm) {
  const n = arm.judgeHigh;
  const k = arm.judgeHighOutcomeFailed;
  return {
    ...arm,
    disagreementRate: n === 0 ? null : k / n,
    interval95: wilson(k, n),
    sample: n === 0 ? 'none' : n < SMALL_SAMPLE ? 'small' : 'ok',
  };
}

/** The two arms over the runs whose second judge was a model, or null when no run has `judge-arms.jsonl`. */
function armsReport(runs) {
  const withArms = runs.filter((r) => r.arms !== null);
  if (withArms.length === 0) return null;
  const counted = withArms.filter((r) => !r.arms.scriptedJudge);
  const total = counted.reduce((sum, r) => addArms(sum, r.arms.counts), emptyArms());
  return {
    runsRead: withArms.length,
    runsCounted: counted.length,
    runsExcludedScriptedJudge: withArms.length - counted.length,
    total: { ...total, informed: armRate(total.informed), blind: armRate(total.blind) },
  };
}

/** The report as data: one entry per run, and the total over the runs whose judge was a model. */
export function report(dirs, minSatisfaction = 0) {
  const seen = new Set();
  const runs = [];
  for (const dir of dirs) {
    for (const runDir of resolveRunDirs(dir)) {
      if (seen.has(runDir)) continue;
      seen.add(runDir);
      runs.push(countRun(runDir, minSatisfaction));
    }
  }
  const counted = runs.filter((r) => !r.scriptedJudge);
  const total = counted.reduce((sum, r) => add(sum, r.counts), emptyCounts());
  const dates = counted
    .map((r) => r.date)
    .filter((d) => d !== null)
    .sort();
  const n = total.judgeHigh;
  const k = total.judgeHighOutcomeFailed;
  return {
    high:
      minSatisfaction > 0
        ? `judge success and satisfaction >= ${minSatisfaction}`
        : 'judge success',
    runsRead: runs.length,
    runsCounted: counted.length,
    runsExcludedScriptedJudge: runs.length - counted.length,
    firstRunDate: dates[0] ?? null,
    lastRunDate: dates.at(-1) ?? null,
    total,
    disagreementRate: n === 0 ? null : k / n,
    interval95: wilson(k, n),
    sample: n === 0 ? 'none' : n < SMALL_SAMPLE ? 'small' : 'ok',
    arms: armsReport(runs),
    runs,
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

function countCells(c) {
  return [c.sessions, c.anchoredOutcome, c.judged, c.judgeHigh, c.judgeHighOutcomeFailed];
}

export function render(r) {
  const lines = [
    `judge vs anchored outcome · ${r.runsRead} run(s) read, ${r.runsCounted} counted · rated high = ${r.high}`,
    '',
    table([
      [
        'run',
        'date',
        'judge model',
        'sessions',
        'anchored outcome',
        'judged',
        'rated high',
        'of those, outcome failed',
        'counted',
      ],
      ...r.runs.map((run) => [
        run.runId,
        run.date ?? 'unknown',
        run.judgeModel ?? 'unknown',
        ...countCells(run.counts),
        run.scriptedJudge ? 'no (scripted judge)' : 'yes',
      ]),
      ['total counted', '', '', ...countCells(r.total), ''],
    ]),
    '',
  ];
  const n = r.total.judgeHigh;
  const k = r.total.judgeHighOutcomeFailed;
  if (r.sample === 'none') {
    lines.push(
      `outcome check failed on rated-high work: undefined (0 of 0). No sample: no counted session carries a judgement beside an anchored outcome.`,
    );
  } else {
    const span =
      r.firstRunDate === r.lastRunDate ? r.firstRunDate : `${r.firstRunDate} to ${r.lastRunDate}`;
    lines.push(
      `outcome check failed on rated-high work: ${k} of ${n} (${pct(r.disagreementRate)}, 95% Wilson interval ${pct(r.interval95.low)}–${pct(r.interval95.high)}), runs dated ${span}`,
    );
    if (r.sample === 'small')
      lines.push(
        `Small sample: ${n} rated-high session(s), under ${SMALL_SAMPLE}. Quote the counts, not the rate.`,
      );
    lines.push(
      `the other direction: ${r.total.judgeLowOutcomePassed} of ${r.total.judgeLow} session(s) the judge did not rate high passed the outcome check`,
    );
  }
  const skipped = [];
  if (r.total.judgeDecided > 0)
    skipped.push(`${r.total.judgeDecided} in scenarios where the judge decides the outcome`);
  if (r.total.noOutcome > 0) skipped.push(`${r.total.noOutcome} without an outcome`);
  if (r.total.notJudged > 0) skipped.push(`${r.total.notJudged} without a judgement`);
  if (skipped.length > 0) lines.push(`counted sessions left out: ${skipped.join(', ')}`);
  for (const run of r.runs) {
    if (run.scriptedJudge) continue;
    for (const d of run.disagreements)
      lines.push(
        `  ${d.sessionId}: outcome ${d.outcome}${d.outcomeReason ? ` (${d.outcomeReason})` : ''}; judge satisfaction ${d.satisfaction}/5, confidence ${d.confidence}: ${d.summary}`,
      );
  }
  if (r.arms !== null) lines.push('', ...renderArms(r));
  return lines.join('\n');
}

function armLine(name, arm) {
  const label = `${name}:`.padEnd(10);
  if (arm.sample === 'none')
    return `${label}outcome check failed on rated-high work: undefined (0 of 0)`;
  return `${label}outcome check failed on rated-high work: ${arm.judgeHighOutcomeFailed} of ${arm.judgeHigh} (${pct(arm.disagreementRate)}, 95% Wilson interval ${pct(arm.interval95.low)}–${pct(arm.interval95.high)})`;
}

function renderArms(r) {
  const a = r.arms;
  const armRows = (first, counts, last) =>
    ARMS.map((arm, i) => [
      ...(i === 0 ? first : first.map(() => '')),
      arm,
      counts[arm].judgeHigh,
      counts[arm].judgeHighOutcomeFailed,
      ...(i === 0 ? last : last.map(() => '')),
    ]);
  const lines = [
    `blind arm · ${a.runsRead} run(s) with ${ARMS_FILE}, ${a.runsCounted} counted · each session judged twice: informed read the SESSION ENDED trailer, blind did not`,
    '',
    table([
      [
        'run',
        'judge model',
        'judged twice',
        'outcome failed',
        'arm',
        'rated high',
        'of those, outcome failed',
        'verdict moved',
        'counted',
      ],
      ...r.runs
        .filter((run) => run.arms !== null)
        .flatMap((run) =>
          armRows(
            [
              run.runId,
              run.arms.judgeModel ?? 'unknown',
              run.arms.counts.judgedTwice,
              run.arms.counts.outcomeFailed,
            ],
            run.arms.counts,
            [
              `${run.arms.counts.moved} of ${run.arms.counts.judgedTwice}`,
              run.arms.scriptedJudge ? 'no (scripted judge)' : 'yes',
            ],
          ),
        ),
      ...armRows(['total counted', '', a.total.judgedTwice, a.total.outcomeFailed], a.total, [
        `${a.total.moved} of ${a.total.judgedTwice}`,
        '',
      ]),
    ]),
    '',
    armLine('informed', a.total.informed),
    armLine('blind', a.total.blind),
  ];
  if (a.total.judgedTwice === 0) {
    lines.push(
      'verdict moved by the trailer: undefined (0 of 0). No sample: no counted session was judged in both arms.',
    );
    return lines;
  }
  lines.push(
    `verdict moved by the trailer: ${a.total.moved} of ${a.total.judgedTwice} session(s) judged twice (${a.total.highOnlyBlind} rated high only blind, ${a.total.highOnlyInformed} rated high only informed)`,
  );
  const smallest = Math.min(a.total.informed.judgeHigh, a.total.blind.judgeHigh);
  if (smallest < SMALL_SAMPLE)
    lines.push(
      `Small sample: an arm has ${smallest} rated-high session(s), under ${SMALL_SAMPLE}. Quote the counts, not the rates.`,
    );
  if (a.total.rowCompared > 0)
    lines.push(
      `informed re-judgement against the judgement the run stored: same success call on ${a.total.rowSame} of ${a.total.rowCompared}`,
    );
  for (const run of r.runs) {
    if (run.arms === null || run.arms.scriptedJudge) continue;
    for (const m of run.arms.moved)
      lines.push(
        `  ${m.sessionId}: outcome ${m.outcome}${m.outcomeReason ? ` (${m.outcomeReason})` : ''}; rated high only ${m.ratedHighBy}; informed: ${m.informedSummary} blind: ${m.blindSummary}`,
      );
  }
  return lines;
}

function main(argv) {
  const dirs = [];
  let json = false;
  let minSatisfaction = 0;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--min-satisfaction') {
      minSatisfaction = Number(argv[++i]);
      if (!Number.isInteger(minSatisfaction) || minSatisfaction < 1 || minSatisfaction > 5)
        usage('--min-satisfaction takes an integer from 1 to 5');
    } else if (arg.startsWith('--')) usage(`unknown option ${arg}`);
    else dirs.push(arg);
  }
  if (dirs.length === 0) usage('missing run or output directory');
  let result;
  try {
    result = report(dirs, minSatisfaction);
  } catch (error) {
    usage(error instanceof Error ? error.message : String(error));
  }
  process.stdout.write(`${json ? JSON.stringify(result, null, 2) : render(result)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2));
