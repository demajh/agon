// The rules report.mjs reads by, each tried on an altered copy of the two runs beside this file.
// Needs only Node: `node --test examples/red-then-green/report.test.mjs`.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatReport, readRuns, report } from './report.mjs';

const RUNS = join(dirname(fileURLToPath(import.meta.url)), 'runs');
const EXPORT = 'control/export-invoices';

/** The report's row for the export case after `alter(redRun, redSession, greenRun)`. */
function exportRow(alter = () => {}) {
  const runs = readRuns(RUNS);
  const [first, second] = runs;
  alter(
    first,
    first.sessions.find((s) => s.scenarioId === 'export-invoices'),
    second,
  );
  const r = report(runs, second.run.id);
  return { row: r.rows.find((x) => x.case === EXPORT), text: formatReport(r) };
}

test('a pass prints the failing run, its date and the kept steps', () => {
  const [first] = readRuns(RUNS);
  const { row, text } = exportRow();
  assert.equal(row.priorFailure.runId, first.run.id);
  assert.equal(row.priorFailure.failedAt.slice(0, 10), '2026-11-03');
  for (const line of row.priorFailure.artifact.lines)
    assert.equal(first.steps[line - 1].row.sessionId, row.priorFailure.sessionId);
  assert.ok(text.includes(`failed 2026-11-03 in ${first.run.id}`));
});

test('a case that only ever passed, and one no earlier run had, have no prior failure', () => {
  const r = report(readRuns(RUNS));
  const line = (id) =>
    formatReport(r)
      .split('\n')
      .find((l) => l.startsWith(`control/${id}`));
  assert.match(line('create-project'), /no prior failure on record \(passed earlier: 1\)$/);
  assert.match(line('invite-teammate'), /no prior failure on record \(not in an earlier run\)$/);
});

test('a failure dated after the pass is not a prior failure', () => {
  const { row } = exportRow((_run, red) => {
    red.startedAt = '2026-11-18T09:00:00.000Z';
    red.finishedAt = '2026-11-18T09:00:01.000Z';
  });
  assert.equal(row.priorFailure, null);
});

test('a failure under another success criterion is named but not counted', () => {
  const { row, text } = exportRow((_run, _red, green) => {
    const scenario = green.run.config.scenarios.find((s) => s.id === 'export-invoices');
    scenario.success = { type: 'url', pattern: '/' };
  });
  assert.equal(row.priorFailure, null);
  assert.ok(text.includes('failed under another definition of the case, not counted: 1'));
});

test('an interrupted or errored session is not a red', () => {
  for (const outcome of [undefined, 'error']) {
    const { row, text } = exportRow((_run, red) => {
      red.outcome = outcome;
    });
    assert.equal(row.priorFailure, null);
    assert.ok(text.includes('no prior failure on record (earlier without a verdict: 1)'));
  }
});

test('a failure whose steps are gone still prints, and says so', () => {
  const { row, text } = exportRow((run) => {
    run.steps = [];
  });
  assert.equal(row.priorFailure.artifact, null);
  assert.ok(text.includes('artifact: not kept'));
});

test('the failing run itself reports the failure as a failure', () => {
  const runs = readRuns(RUNS);
  const row = report(runs, runs[0].run.id).rows.find((x) => x.case === EXPORT);
  assert.equal(row.result, 'failed');
  assert.equal('priorFailure' in row, false);
});
