#!/usr/bin/env node
// For every row of the newest run that is green today, the last earlier failure the kept history
// can show, and a different line when the history cannot show one.
//
//   node scripts/prior-failure.mjs ./agon-out                      # newest run under the output directory
//   node scripts/prior-failure.mjs ./agon-out --run run_abc123     # another run as "today"
//   node scripts/prior-failure.mjs ./agon-out --ledger-dir <dir>   # default <parent of out>/.agon/ledger
//   node scripts/prior-failure.mjs ./agon-out --json
//
// A row is one variant on one scenario. It is green when it has at least one session in the run
// and every one of them ended with outcome `success`. Two things are read (docs/run-retention.md):
// the run directories under the output directory (`run.json`, `sessions.jsonl`), which hold the
// outcomes, and the evaluation ledger of the run's sample (docs/trial-ledger.md), which holds one
// `started` row per run and variant and no outcomes. The ledger outlives a removed run directory,
// so it is what tells a run that was searched from a run that existed and left no sessions.
//
// The answers are kept apart:
//
//   last failure found       a kept run holds a failure of the row, and every later run is kept
//   no prior failure found   every earlier run on the ledger is kept and was searched; none failed
//   no record kept           earlier runs may exist, and the sessions of none of them are kept
//   not established          some earlier runs were searched and others have no record
//
// Needs only Node.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

function usage(message) {
  process.stderr.write(
    `${message}\nusage: node scripts/prior-failure.mjs <output dir> [--run <run id>] [--ledger-dir <dir>] [--json]\n`,
  );
  process.exit(1);
}

function readJsonl(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

/** Every `run_*` directory under the output directory that has a `run.json`. */
function readRunDirs(outDir) {
  if (!existsSync(outDir)) throw new Error(`no such directory: ${outDir}`);
  const runs = [];
  for (const name of readdirSync(outDir).sort()) {
    const dir = join(outDir, name);
    if (!name.startsWith('run_') || !existsSync(join(dir, 'run.json'))) continue;
    const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
    const sessionsFile = join(dir, 'sessions.jsonl');
    runs.push({
      id: run.id ?? name,
      at: run.startedAt ?? run.createdAt ?? null,
      sampleHash: run.sampleHash ?? null,
      variants: Array.isArray(run.variants) ? run.variants : [],
      experiment: run.config?.name ?? null,
      scenarios: (run.config?.scenarios ?? []).map((s) => s.id),
      sessions: existsSync(sessionsFile) ? readJsonl(sessionsFile) : null,
    });
  }
  return runs;
}

const outcomeOf = (s) => s.outcome ?? null;

/** Sessions of one row in one run, counted by how they ended. */
function tallyRow(sessions, variant, scenario) {
  const row = sessions.filter((s) => s.variant === variant && s.scenarioId === scenario);
  const failed = {};
  let passed = 0;
  let noOutcome = 0;
  for (const s of row) {
    const outcome = outcomeOf(s);
    if (outcome === 'success') passed += 1;
    else if (outcome === null) noOutcome += 1;
    else failed[outcome] = (failed[outcome] ?? 0) + 1;
  }
  const failedCount = Object.values(failed).reduce((a, b) => a + b, 0);
  return { sessions: row.length, passed, failed: failedCount, failedBy: failed, noOutcome };
}

/**
 * The history of every row of one run, as data.
 *
 * `runs` in the result lists every earlier run of the same sample that the ledger or the output
 * directory knows, newest first, with `record: true` when its sessions are kept.
 */
export function history(outDir, options = {}) {
  const root = resolve(outDir);
  const dirs = readRunDirs(root);
  if (dirs.length === 0) throw new Error(`no run_* directory with a run.json under ${root}`);
  const byTime = (a, b) => String(a.at).localeCompare(String(b.at));
  const today =
    options.run === undefined
      ? [...dirs].sort(byTime).at(-1)
      : dirs.find((r) => r.id === options.run);
  if (today === undefined) throw new Error(`no run ${options.run} under ${root}`);
  if (today.sessions === null) throw new Error(`${today.id} has no sessions.jsonl`);

  const ledgerDir = resolve(options.ledgerDir ?? join(dirname(root), '.agon', 'ledger'));
  const ledgerFile =
    today.sampleHash === null ? null : join(ledgerDir, `${today.sampleHash}.jsonl`);
  const ledgerEntries =
    ledgerFile !== null && existsSync(ledgerFile) ? readJsonl(ledgerFile) : null;

  // Every run of this sample that anything still names: the ledger's rows, then the directories.
  const known = new Map();
  for (const e of ledgerEntries ?? []) {
    if (e.event !== 'started') continue;
    const run = known.get(e.runId) ?? {
      id: e.runId,
      at: e.at,
      variants: new Set(),
      onLedger: true,
    };
    run.variants.add(e.variant);
    if (String(e.at) < String(run.at)) run.at = e.at;
    known.set(e.runId, run);
  }
  const sameSample = dirs.filter((r) => r.sampleHash !== null && r.sampleHash === today.sampleHash);
  const notOnLedger = [];
  for (const r of today.sampleHash === null ? [today] : sameSample) {
    const run = known.get(r.id) ?? { id: r.id, at: r.at, variants: new Set(), onLedger: false };
    if (!run.onLedger) notOnLedger.push(r.id);
    for (const v of r.variants) run.variants.add(v);
    if (r.at !== null) run.at = r.at;
    run.sessions = r.sessions;
    known.set(r.id, run);
  }
  // The ledger can vouch for which runs existed only if it lists every run that is still here.
  const ledgerComplete = ledgerEntries !== null && notOnLedger.length === 0;

  const todayAt = known.get(today.id).at;
  const earlier = [...known.values()]
    .filter((r) => r.id !== today.id && String(r.at) < String(todayAt))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .map((r) => ({ ...r, record: Array.isArray(r.sessions) }));

  const rows = [];
  for (const variant of today.variants) {
    for (const scenario of today.scenarios) {
      const now = tallyRow(today.sessions, variant, scenario);
      const green = now.sessions > 0 && now.passed === now.sessions;
      const row = { variant, scenario, today: now, green };
      if (green) Object.assign(row, searchRow(variant, scenario, earlier, ledgerComplete));
      rows.push(row);
    }
  }

  const green = rows.filter((r) => r.green);
  const count = (status) => green.filter((r) => r.status === status).length;
  const share = (n) => (green.length === 0 ? null : n / green.length);
  const summary = {
    rows: rows.length,
    green: green.length,
    notGreen: rows.length - green.length,
    lastFailureFound: count('last_failure_found'),
    noPriorFailureFound: count('no_prior_failure_found'),
    notEstablished: count('not_established'),
    noRecordKept: count('no_record_kept'),
  };
  summary.answered = summary.lastFailureFound + summary.noPriorFailureFound;
  summary.answeredShare = share(summary.answered);
  summary.noRecordKeptShare = share(summary.noRecordKept);

  return {
    runId: today.id,
    experiment: today.experiment,
    sampleHash: today.sampleHash,
    startedAt: todayAt,
    outDir: root,
    ledger: {
      file: ledgerFile,
      present: ledgerEntries !== null,
      complete: ledgerComplete,
      runsNotOnLedger: notOnLedger,
    },
    earlierRuns: earlier.map((r) => ({
      id: r.id,
      at: r.at,
      variants: [...r.variants],
      onLedger: r.onLedger,
      record: r.record,
    })),
    otherSampleRuns: dirs.filter((r) => !known.has(r.id)).map((r) => r.id),
    rows,
    summary,
  };
}

/** Walks the earlier runs that evaluated the row's variant, newest first, until a failure. */
function searchRow(variant, scenario, earlier, ledgerComplete) {
  const runs = earlier.filter((r) => r.variants.has(variant));
  const searched = [];
  const noRecord = [];
  let noOutcome = 0;
  let found = null;
  for (const run of runs) {
    if (!run.record) {
      noRecord.push(run.id);
      continue;
    }
    const t = tallyRow(run.sessions, variant, scenario);
    if (t.failed > 0) {
      found = { runId: run.id, at: run.at, ...t };
      break;
    }
    searched.push(run.id);
    noOutcome += t.noOutcome;
  }
  // Without a ledger that lists every kept run, runs whose directory is gone cannot be counted.
  const gaps = noRecord.length > 0 || !ledgerComplete;
  const base = {
    earlierRuns: runs.length,
    searchedClean: searched,
    noRecord,
    sessionsWithoutOutcome: noOutcome,
  };
  if (found !== null) {
    // `noRecord` holds only runs newer than the failure here: the walk stopped at it.
    return { status: gaps ? 'not_established' : 'last_failure_found', failure: found, ...base };
  }
  if (!gaps) return { status: 'no_prior_failure_found', failure: null, ...base };
  if (searched.length === 0) return { status: 'no_record_kept', failure: null, ...base };
  return { status: 'not_established', failure: null, ...base };
}

const runs = (n) => `${n} ${n === 1 ? 'run' : 'runs'}`;
const pct = (x) => `${Math.round(x * 100)}%`;
const when = (at) => String(at).replace(/\.\d+Z$/, 'Z');

function failureCell(row, ledger) {
  const unknownRuns = ledger.complete
    ? ''
    : ledger.present
      ? '; the ledger does not list every kept run, so removed runs cannot be counted'
      : '; no ledger for this sample, so removed runs cannot be counted';
  const f = row.failure;
  const what =
    f === null
      ? ''
      : `${when(f.at)} ${f.runId}: ${f.failed} of ${f.sessions} sessions did not pass (${Object.entries(
          f.failedBy,
        )
          .map(([k, n]) => `${k} ${n}`)
          .join(', ')})`;
  switch (row.status) {
    case 'last_failure_found':
      return row.searchedClean.length === 0
        ? `${what} · no run between it and this one`
        : `${what} · ${runs(row.searchedClean.length)} since, all kept, none failed`;
    case 'no_prior_failure_found': {
      const tail =
        row.sessionsWithoutOutcome > 0
          ? ` (${row.sessionsWithoutOutcome} sessions in them reached no outcome)`
          : '';
      return row.earlierRuns === 0
        ? 'no prior failure found: the ledger lists no earlier run of this variant'
        : `no prior failure found: ${row.earlierRuns} of ${runs(row.earlierRuns)} searched${tail}`;
    }
    case 'no_record_kept':
      return row.noRecord.length > 0
        ? `no record kept: ${runs(row.noRecord.length)} on the ledger, sessions of none kept`
        : `no record kept: no earlier run directory${unknownRuns}`;
    default:
      if (f !== null) {
        return row.noRecord.length > 0
          ? `not established: failed ${what}, but ${runs(row.noRecord.length)} after it left no record`
          : `not established: failed ${what}${unknownRuns}`;
      }
      return row.noRecord.length > 0
        ? `not established: no failure in ${runs(row.searchedClean.length)} searched; ${runs(row.noRecord.length)} left no record`
        : `not established: no failure in ${runs(row.searchedClean.length)} searched${unknownRuns}`;
  }
}

function table(headers, rows) {
  const cells = [headers, ...rows];
  const widths = headers.map((_, i) => Math.max(...cells.map((r) => String(r[i] ?? '').length)));
  return cells
    .map((r) =>
      r
        .map((c, i) => String(c).padEnd(widths[i]))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

export function formatReport(h) {
  const s = h.summary;
  const kept = h.earlierRuns.filter((r) => r.record).length;
  const sample = h.sampleHash === null ? 'no sample hash' : `sample ${h.sampleHash.slice(0, 12)}`;
  const lines = [
    `${h.runId}${h.experiment === null ? '' : ` (${h.experiment})`} started ${when(h.startedAt)} · ${sample} · simulated sessions`,
    h.ledger.present
      ? `earlier runs of this sample: ${h.earlierRuns.length} known · ${kept} with sessions kept · ${h.earlierRuns.length - kept} with no record`
      : `earlier runs of this sample: ${kept} kept run ${kept === 1 ? 'directory' : 'directories'} · no ledger at ${h.ledger.file === null ? '(the run has no sample hash)' : relative(process.cwd(), h.ledger.file)}`,
  ];
  if (h.ledger.present && !h.ledger.complete) {
    lines.push(`the ledger does not list ${h.ledger.runsNotOnLedger.join(', ')}`);
  }
  if (h.otherSampleRuns.length > 0) {
    lines.push(
      `${runs(h.otherSampleRuns.length)} of another sample under the directory, not searched`,
    );
  }
  lines.push(
    '',
    table(
      ['variant', 'scenario', 'today', 'last earlier failure'],
      h.rows.map((r) => [
        r.variant,
        r.scenario,
        r.today.sessions === 0 ? 'no session' : `${r.today.passed}/${r.today.sessions} passed`,
        r.green ? failureCell(r, h.ledger) : 'not green today',
      ]),
    ),
    '',
  );
  if (s.green === 0) {
    lines.push(`0 of ${s.rows} rows are green today.`);
  } else {
    lines.push(
      `${s.green} of ${s.rows} rows are green today. Of those ${s.green}:`,
      `  ${s.answered} answered (${pct(s.answeredShare)}): ${s.lastFailureFound} last failure found, ${s.noPriorFailureFound} no prior failure found`,
      `  ${s.notEstablished} not established: part of the history was searched, part left no record`,
      `  ${s.noRecordKept} no record kept (${pct(s.noRecordKeptShare)}): cannot be reconstructed at all`,
    );
  }
  lines.push(
    '',
    '  "no prior failure found" is a claim about a search: every earlier run the ledger lists for the',
    '  variant still has its sessions, and none of them holds a failure of the row. "no record kept" is a',
    '  claim about the store: nothing was searched, and the row may have failed in any of those runs.',
    '  A failure is a session that ended with an outcome other than success; a session with no outcome',
    '  (interrupted, errored before it began) is neither. The search reaches back to the oldest ledger',
    '  row of the sample and says nothing about what came before it.',
  );
  return lines.join('\n');
}

function main(argv) {
  const options = {};
  const dirs = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--run' || arg === '--ledger-dir') {
      const value = argv[++i];
      if (value === undefined) usage(`${arg} needs a value`);
      options[arg === '--run' ? 'run' : 'ledgerDir'] = value;
    } else if (arg.startsWith('--')) usage(`unknown option ${arg}`);
    else dirs.push(arg);
  }
  if (dirs.length !== 1) usage('expected one output directory');
  let h;
  try {
    h = history(dirs[0], options);
  } catch (error) {
    usage(error instanceof Error ? error.message : String(error));
  }
  process.stdout.write(options.json ? `${JSON.stringify(h, null, 2)}\n` : `${formatReport(h)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  main(process.argv.slice(2));
}
