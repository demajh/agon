// Exercises scripts/prior-failure.mjs on output directories written here in the JSONL sink's shape,
// and on the recorded history under examples/prior-failure.
// The sessions written here are constructed for the test and are not measurements.
// Run with `node --test scripts/prior-failure.test.mjs`; needs no build.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { formatReport, history } from './prior-failure.mjs';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), 'prior-failure-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const SAMPLE = 'a'.repeat(64);
const at = (day) => `2026-01-${String(day).padStart(2, '0')}T00:00:00.000Z`;

/**
 * One history: `runs` oldest first, each `{ outcomes: { 'variant|scenario': [...] }, kept, ledger }`.
 * `kept: false` leaves the run on the ledger with no directory; `ledger: false` leaves it off the ledger.
 */
function write(name, runs, { ledger = true, sample = SAMPLE } = {}) {
  const root = join(tmp, name);
  const out = join(root, 'agon-out');
  mkdirSync(out, { recursive: true });
  const entries = [];
  runs.forEach((run, i) => {
    const id = `run_${String(i + 1).padStart(2, '0')}`;
    const rows = Object.keys(run.outcomes);
    const variants = [...new Set(rows.map((r) => r.split('|')[0]))];
    const scenarios = [...new Set(rows.map((r) => r.split('|')[1]))];
    if (run.ledger !== false) {
      for (const variant of variants) {
        entries.push({ sampleHash: sample, runId: id, variant, event: 'started', at: at(i + 1) });
      }
    }
    if (run.kept === false) return;
    mkdirSync(join(out, id));
    writeFileSync(
      join(out, id, 'run.json'),
      JSON.stringify({
        id,
        startedAt: at(i + 1),
        sampleHash: run.sample ?? sample,
        variants,
        config: { name: name, scenarios: scenarios.map((s) => ({ id: s })) },
      }),
    );
    const sessions = rows.flatMap((row) =>
      run.outcomes[row].map((outcome) => ({
        variant: row.split('|')[0],
        scenarioId: row.split('|')[1],
        ...(outcome === null ? { status: 'failed' } : { status: 'finished', outcome }),
      })),
    );
    writeFileSync(
      join(out, id, 'sessions.jsonl'),
      sessions.map((s) => JSON.stringify(s)).join('\n'),
    );
  });
  if (ledger) {
    mkdirSync(join(root, '.agon', 'ledger'), { recursive: true });
    writeFileSync(
      join(root, '.agon', 'ledger', `${sample}.jsonl`),
      entries.map((e) => JSON.stringify(e)).join('\n'),
    );
  }
  return out;
}

const pass = { 'control|a': ['success', 'success'] };
const fail = { 'control|a': ['success', 'gave_up'] };
const only = (h) => h.rows[0];

describe('a green row', () => {
  it('shows its last failure when every later run is kept', () => {
    const h = history(
      write('found', [
        { outcomes: pass, kept: false },
        { outcomes: fail },
        { outcomes: pass },
        { outcomes: pass },
      ]),
    );
    assert.equal(h.runId, 'run_04');
    assert.equal(only(h).status, 'last_failure_found');
    assert.equal(only(h).failure.runId, 'run_02');
    assert.deepEqual(only(h).failure.failedBy, { gave_up: 1 });
    assert.deepEqual(only(h).searchedClean, ['run_03']);
  });

  it('says "no prior failure found" only when every earlier run on the ledger was searched', () => {
    const h = history(write('clean', [{ outcomes: pass }, { outcomes: pass }, { outcomes: pass }]));
    assert.equal(only(h).status, 'no_prior_failure_found');
    assert.match(formatReport(h), /no prior failure found: 2 of 2 runs searched/);
  });

  it('says "no prior failure found" for a first run the ledger vouches for', () => {
    const h = history(write('first', [{ outcomes: pass }]));
    assert.equal(only(h).status, 'no_prior_failure_found');
    assert.match(formatReport(h), /the ledger lists no earlier run of this variant/);
  });

  it('says "no record kept" when the ledger lists earlier runs and none left sessions', () => {
    const h = history(
      write('gone', [
        { outcomes: fail, kept: false },
        { outcomes: pass, kept: false },
        { outcomes: pass },
      ]),
    );
    assert.equal(only(h).status, 'no_record_kept');
    assert.deepEqual(only(h).noRecord, ['run_02', 'run_01']);
    assert.equal(h.summary.noRecordKeptShare, 1);
    assert.match(formatReport(h), /no record kept: 2 runs on the ledger, sessions of none kept/);
    assert.doesNotMatch(formatReport(h), /no prior failure found: /);
  });

  it('says "no record kept" when there is no ledger and no earlier directory', () => {
    const h = history(write('bare', [{ outcomes: pass }], { ledger: false }));
    assert.equal(h.ledger.present, false);
    assert.equal(only(h).status, 'no_record_kept');
  });

  it('is not established when some earlier runs were searched and others left no record', () => {
    const h = history(
      write('partial', [{ outcomes: pass, kept: false }, { outcomes: pass }, { outcomes: pass }]),
    );
    assert.equal(only(h).status, 'not_established');
    assert.equal(only(h).failure, null);
  });

  it('does not call a failure the last one when a later run left no record', () => {
    const h = history(
      write('later-gap', [{ outcomes: fail }, { outcomes: pass, kept: false }, { outcomes: pass }]),
    );
    assert.equal(only(h).status, 'not_established');
    assert.equal(only(h).failure.runId, 'run_01');
    assert.match(formatReport(h), /but 1 run after it left no record/);
  });

  it('claims no complete search without a ledger, or with one that misses a kept run', () => {
    const none = history(
      write('no-ledger', [{ outcomes: pass }, { outcomes: pass }], { ledger: false }),
    );
    assert.equal(only(none).status, 'not_established');
    const short = history(
      write('short-ledger', [{ outcomes: pass, ledger: false }, { outcomes: pass }]),
    );
    assert.equal(short.ledger.complete, false);
    assert.deepEqual(short.ledger.runsNotOnLedger, ['run_01']);
    assert.equal(only(short).status, 'not_established');
  });

  it('is searched only in runs that evaluated its variant', () => {
    const h = history(
      write('variants', [
        { outcomes: { 'control|a': ['success'], 'old|a': ['gave_up'] }, kept: false },
        { outcomes: { 'control|a': ['success'], 'new|a': ['success'] } },
        { outcomes: { 'control|a': ['success'], 'new|a': ['success'], 'old|a': ['success'] } },
      ]),
    );
    const status = Object.fromEntries(h.rows.map((r) => [r.variant, r.status]));
    assert.deepEqual(status, {
      control: 'not_established',
      new: 'no_prior_failure_found',
      old: 'no_record_kept',
    });
    assert.equal(h.summary.green, 3);
    assert.equal(h.summary.answered, 1);
  });

  it('does not count a session without an outcome as a failure, and reports it', () => {
    const h = history(
      write('interrupted', [{ outcomes: { 'control|a': ['success', null] } }, { outcomes: pass }]),
    );
    assert.equal(only(h).status, 'no_prior_failure_found');
    assert.equal(only(h).sessionsWithoutOutcome, 1);
  });
});

describe('rows and runs outside the count', () => {
  it('leaves a row that is not green today out of the proportion', () => {
    const h = history(
      write('red', [
        { outcomes: pass },
        { outcomes: { 'control|a': ['success', null], 'control|b': ['success'] } },
      ]),
    );
    assert.equal(h.rows[0].green, false);
    assert.equal(h.rows[0].status, undefined);
    assert.deepEqual([h.summary.rows, h.summary.green, h.summary.notGreen], [2, 1, 1]);
  });

  it('does not search a run of another sample, and names it', () => {
    const h = history(
      write('other-sample', [
        { outcomes: fail, sample: 'b'.repeat(64), ledger: false },
        { outcomes: pass },
      ]),
    );
    assert.deepEqual(h.otherSampleRuns, ['run_01']);
    assert.equal(only(h).status, 'no_prior_failure_found');
  });

  it('takes --run as today and looks only at runs before it', () => {
    const out = write('as-of', [{ outcomes: pass }, { outcomes: pass }, { outcomes: fail }]);
    const h = history(out, { run: 'run_02' });
    assert.equal(only(h).status, 'no_prior_failure_found');
    assert.equal(only(h).earlierRuns, 1);
  });
});

describe('the recorded history under examples/prior-failure', () => {
  const h = history(join(REPO_ROOT, 'examples', 'prior-failure', 'runs'));

  it('gives the four answers of the README', () => {
    const status = Object.fromEntries(h.rows.map((r) => [`${r.variant}|${r.scenario}`, r.status]));
    assert.deepEqual(status, {
      'control|sign-up': 'last_failure_found',
      'control|first-project': 'not_established',
      'short-form|sign-up': 'no_record_kept',
      'short-form|first-project': 'no_record_kept',
      'guided|sign-up': 'last_failure_found',
      'guided|first-project': 'no_prior_failure_found',
    });
  });

  it('counts 2 of 6 green rows as not reconstructable at all', () => {
    assert.deepEqual(
      [h.summary.green, h.summary.answered, h.summary.notEstablished, h.summary.noRecordKept],
      [6, 3, 1, 2],
    );
    assert.equal(h.earlierRuns.filter((r) => !r.record).length, 2);
  });
});
