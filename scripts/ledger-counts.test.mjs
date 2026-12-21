// Exercises the ordering in scripts/ledger-counts.mjs: entries are read in the order of the
// instants their `at` names, not of the strings. The two cases are the ones canaryseal reported:
// a whole second against the same second with .500, and an `at` written with a -05:00 offset.
// Needs no build; run with `node --test scripts/ledger-counts.test.mjs`.
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(REPO_ROOT, 'scripts', 'ledger-counts.mjs');
const SAMPLE = 'c0ffee'.repeat(10) + 'c0ff';

const dir = mkdtempSync(join(tmpdir(), 'agon-ledger-counts-'));
after(() => rmSync(dir, { recursive: true, force: true }));

function row(event, at, extra = {}) {
  return {
    sampleHash: SAMPLE,
    runId: 'run_1',
    variant: 'pricing-copy',
    variantKey: 'pricing-copy@3e7f1a9d4b60',
    role: 'treatment',
    event,
    at,
    ...extra,
  };
}

function writeLedger(name, rows) {
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
}

function run(file) {
  return spawnSync(process.execPath, [SCRIPT, file, '--json'], { encoding: 'utf8' });
}

function counts(file) {
  const result = run(file);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout)[0];
}

const VOID = { reason: 'wrong url: pointed at staging', voidedBy: 'reviewer' };

describe('ledger-counts ordering', () => {
  it('reads 05:00:00.500Z as after 05:00:00Z', () => {
    // String comparison: "…05:00:00Z".localeCompare("…05:00:00.500Z") === 1, so the void would be
    // read first and the earlier discarded row would close the slot.
    assert.equal('2026-12-20T05:00:00Z'.localeCompare('2026-12-20T05:00:00.500Z'), 1);
    const file = writeLedger('fraction', [
      row('started', '2026-12-20T04:59:00Z'),
      row('discarded', '2026-12-20T05:00:00Z'),
      row('voided', '2026-12-20T05:00:00.500Z', VOID),
    ]);
    const s = counts(file);
    assert.equal(s.roles.treatment.voided, 1);
    assert.equal(s.roles.treatment.missed, 0);
    assert.equal(s.voids[0].at, '2026-12-20T05:00:00.500Z');
  });

  it('reads 00:01:00-05:00 as 05:01:00Z, after a 05:00:30Z row', () => {
    // As text, "T00:01" sorts before "T05:00" although it names the later instant.
    const file = writeLedger('offset', [
      row('started', '2026-12-20T05:00:00Z'),
      row('discarded', '2026-12-20T05:00:30Z'),
      row('voided', '2026-12-20T00:01:00-05:00', VOID),
    ]);
    const s = counts(file);
    assert.equal(s.roles.treatment.voided, 1);
    assert.equal(s.roles.treatment.missed, 0);
  });

  it('reports the earliest started instant as the opening, whatever its offset', () => {
    const file = writeLedger('opened', [
      row('started', '2026-12-20T05:00:00Z'),
      row('started', '2026-12-20T03:30:00-02:00'), // 05:30Z, a second start
    ]);
    assert.equal(counts(file).openSlots[0].openedAt, '2026-12-20T05:00:00Z');
  });

  it('keeps file order between rows at the same instant', () => {
    const file = writeLedger('tie', [
      row('started', '2026-12-20T05:00:00Z'),
      row('discarded', '2026-12-20T06:00:00Z'),
      row('completed', '2026-12-20T01:00:00-05:00'), // the same instant, written after
    ]);
    const s = counts(file);
    assert.equal(s.roles.treatment.filled, 1);
    assert.equal(s.roles.treatment.missed, 0);
  });

  it('refuses an "at" that does not name one instant', () => {
    for (const at of ['Dec 20 2026', '2026-12-20T05:00:00', 'not a time']) {
      const file = writeLedger('bad', [
        row('started', '2026-12-20T05:00:00Z'),
        row('completed', at),
      ]);
      const result = run(file);
      assert.equal(result.status, 1, at);
      assert.match(result.stderr, /bad\.jsonl:2: "at" is not an ISO 8601 time/);
    }
  });

  it('prints the example ledger as before', () => {
    const s = counts(join(REPO_ROOT, 'examples', 'ledger'));
    assert.deepEqual(s.roles.treatment, { opened: 3, filled: 1, missed: 1, voided: 0, open: 1 });
    assert.deepEqual(s.roles.control, { opened: 3, filled: 1, missed: 1, voided: 0, open: 1 });
  });
});
