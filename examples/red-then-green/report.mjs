#!/usr/bin/env node
// A run report that prints, beside every pass, the last time the same case failed: the failing
// run's id, the date, and the failure artifact kept. A pass whose case never failed in the runs
// it was given says "no prior failure on record". Needs only Node.
//
//   node examples/red-then-green/report.mjs                     the newest run under runs/
//   node examples/red-then-green/report.mjs <dir of run_*>      the newest run under another directory
//   node examples/red-then-green/report.mjs <dir> --run <id>    another run of that directory
//   node examples/red-then-green/report.mjs <dir> --json        the same as data
//
// Reads run.json, sessions.jsonl and steps.jsonl as the JSONL sink wrote them.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((text, i) => ({ text, line: i + 1 }))
    .filter(({ text }) => text.trim() !== '')
    .map(({ text, line }) => ({ line, row: JSON.parse(text) }));
}

/** Every run under `dir`, oldest first by its own `startedAt`. */
export function readRuns(dir) {
  const runs = readdirSync(dir)
    .filter((name) => name.startsWith('run_') && existsSync(join(dir, name, 'run.json')))
    .map((name) => ({
      name,
      run: JSON.parse(readFileSync(join(dir, name, 'run.json'), 'utf8')),
      sessions: readJsonl(join(dir, name, 'sessions.jsonl')).map(({ row }) => row),
      steps: readJsonl(join(dir, name, 'steps.jsonl')),
    }));
  const start = ({ run }) => Date.parse(run.startedAt ?? run.createdAt);
  return runs.sort((a, b) => start(a) - start(b));
}

/**
 * What makes two sessions the same case: the variant, the scenario's whole definition and the
 * simulated user. A scenario that kept its id but got an easier success criterion is another case.
 * The sampling weight, the session's seed and its analytics id do not describe the case.
 */
function caseOf(run, session) {
  const { weight: _weight, ...scenario } = run.config.scenarios.find(
    (s) => s.id === session.scenarioId,
  );
  const { seed: _seed, distinctId: _distinctId, ...persona } = session.persona;
  return { variant: session.variant, scenario, persona };
}

/** `error` is the harness or the target breaking and no outcome is a time cap: neither is a red. */
function grade(session) {
  if (session.outcome === 'success') return 'passed';
  if (session.outcome === undefined || session.outcome === 'error') return 'inconclusive';
  return 'failed';
}

/** The failing session's rows in steps.jsonl, or null when they were not kept. */
function artifactOf(entry, session) {
  const steps = entry.steps.filter(({ row }) => row.sessionId === session.id);
  if (steps.length === 0) return null;
  return {
    file: `${entry.name}/steps.jsonl`,
    lines: steps.map(({ line }) => line),
    lastError: steps.map(({ row }) => row.result.error).findLast((e) => e !== undefined) ?? null,
  };
}

export function report(runs, runId) {
  const current = runId === undefined ? runs.at(-1) : runs.find(({ run }) => run.id === runId);
  if (current === undefined) throw new Error(`no such run: ${runId ?? '(the directory has none)'}`);
  const others = runs.filter((entry) => entry !== current);

  const rows = current.sessions.map((session) => {
    const row = {
      case: `${session.variant}/${session.scenarioId}`,
      sessionId: session.id,
      result: grade(session),
      outcome: session.outcome ?? null,
      finishedAt: session.finishedAt ?? null,
    };
    if (row.result !== 'passed') return row;

    // Earlier means finished before this session began, by the timestamps in the records.
    const earlier = others
      .flatMap((entry) => entry.sessions.map((s) => ({ entry, session: s })))
      .filter(
        ({ session: s }) =>
          s.variant === session.variant &&
          s.scenarioId === session.scenarioId &&
          Date.parse(s.finishedAt) < Date.parse(session.startedAt),
      )
      .sort((a, b) => Date.parse(a.session.finishedAt) - Date.parse(b.session.finishedAt));
    const here = caseOf(current.run, session);
    const same = earlier.filter(({ entry, session: s }) =>
      isDeepStrictEqual(caseOf(entry.run, s), here),
    );
    const red = same.findLast(({ session: s }) => grade(s) === 'failed');
    const count = (list, g) => list.filter(({ session: s }) => grade(s) === g).length;
    return {
      ...row,
      priorFailure:
        red === undefined
          ? null
          : {
              runId: red.entry.run.id,
              sessionId: red.session.id,
              failedAt: red.session.finishedAt,
              outcome: red.session.outcome,
              reason: red.session.outcomeReason ?? null,
              artifact: artifactOf(red.entry, red.session),
            },
      earlierSessions: {
        passed: count(same, 'passed'),
        failed: count(same, 'failed'),
        inconclusive: count(same, 'inconclusive'),
        failedUnderAnotherDefinition: count(
          earlier.filter((e) => !same.includes(e)),
          'failed',
        ),
      },
    };
  });
  return {
    runId: current.run.id,
    startedAt: current.run.startedAt ?? null,
    otherRunsRead: others.map(({ run }) => ({ runId: run.id, startedAt: run.startedAt ?? null })),
    rows,
  };
}

const date = (iso) => (iso ? iso.slice(0, 10) : 'undated');

/** Sessions of one run interleave in steps.jsonl: [1, 2, 4] prints as "1-2, 4". */
function ranges(lines) {
  const out = [];
  for (const n of lines) {
    if (out.length > 0 && out.at(-1)[1] === n - 1) out.at(-1)[1] = n;
    else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ');
}

function withoutRed(e) {
  const seen = [];
  if (e.passed > 0) seen.push(`passed earlier: ${e.passed}`);
  if (e.inconclusive > 0) seen.push(`earlier without a verdict: ${e.inconclusive}`);
  if (seen.length === 0) seen.push('not in an earlier run');
  if (e.failedUnderAnotherDefinition > 0)
    seen.push(
      `failed under another definition of the case, not counted: ${e.failedUnderAnotherDefinition}`,
    );
  return `no prior failure on record (${seen.join('; ')})`;
}

export function formatReport(r) {
  const others = r.otherRunsRead.map((o) => `${o.runId} (${date(o.startedAt)})`).join(', ');
  const lines = [`${r.runId} · ${date(r.startedAt)}`, `other runs read: ${others || 'none'}`, ''];
  const width = Math.max(...r.rows.map((row) => row.case.length));
  for (const row of r.rows) {
    const head = `${row.case.padEnd(width)}  ${row.result} ${date(row.finishedAt)}`;
    const indent = ' '.repeat(width + 2);
    if (row.result !== 'passed') {
      lines.push(`${head}  (${row.outcome ?? 'no outcome'})`);
    } else if (row.priorFailure === null) {
      lines.push(`${head}  ${withoutRed(row.earlierSessions)}`);
    } else {
      const { runId, failedAt, outcome, reason, artifact } = row.priorFailure;
      lines.push(`${head}  failed ${date(failedAt)} in ${runId}`);
      lines.push(`${indent}failure: ${outcome}${reason === null ? '' : `: ${reason}`}`);
      if (artifact === null) {
        lines.push(`${indent}artifact: not kept (no steps recorded for that session)`);
      } else {
        lines.push(`${indent}artifact: ${artifact.file}, lines ${ranges(artifact.lines)}`);
        if (artifact.lastError !== null) lines.push(`${indent}last error: ${artifact.lastError}`);
      }
    }
  }
  const passed = r.rows.filter((row) => row.result === 'passed');
  const red = passed.filter((row) => row.priorFailure !== null).length;
  lines.push(
    '',
    `${passed.length} of ${r.rows.length} passed: ${red} with a prior failure, ${passed.length - red} with none on record`,
  );
  return lines.join('\n');
}

function main(argv) {
  const args = [...argv];
  const json = args.includes('--json');
  if (json) args.splice(args.indexOf('--json'), 1);
  const at = args.indexOf('--run');
  const runId = at === -1 ? undefined : args.splice(at, 2)[1];
  const dir = args[0] ?? join(dirname(fileURLToPath(import.meta.url)), 'runs');
  if (args.length > 1 || dir.startsWith('--') || (at !== -1 && runId === undefined)) {
    process.stderr.write('usage: node report.mjs [directory of run_*] [--run <run id>] [--json]\n');
    process.exit(1);
  }
  const r = report(readRuns(dir), runId);
  process.stdout.write(`${json ? JSON.stringify(r, null, 2) : formatReport(r)}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
