// Exercises scripts/judge-overrules.mjs on run directories written here in the JSONL sink's shape,
// on the invented example and on the committed fixture run. The sessions are constructed for the
// test and are not measurements. Run with `node --test scripts/judge-overrules.test.mjs`; needs no build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import {
  CHANGE_KINDS,
  REPO_CHANGES,
  checkChanges,
  periodOf,
  readChanges,
  render,
  report,
} from './judge-overrules.mjs';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INVENTED = join(REPO_ROOT, 'examples', 'judge-overrules', 'invented');
const INVENTED_CHANGES = join(REPO_ROOT, 'examples', 'judge-overrules', 'invented-changes.jsonl');
const out = mkdtempSync(join(tmpdir(), 'judge-overrules-'));
after(() => rmSync(out, { recursive: true, force: true }));

const judgement = (success, satisfaction = 4) => ({
  success,
  satisfaction,
  frustration: 2,
  confidence: 0.8,
  summary: success ? 'Looked done.' : 'Did not finish.',
});

const SCENARIOS = [
  { id: 'anchored', success: { type: 'event', name: 'project_created' } },
  { id: 'judged', success: { type: 'judge' } },
];

function writeRun(root, id, { startedAt, judgeModel, sessions }) {
  const dir = join(out, root, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({
      id,
      startedAt,
      config: { scenarios: SCENARIOS, defaults: { model: 'some/user', judgeModel } },
    }),
  );
  writeFileSync(
    join(dir, 'sessions.jsonl'),
    sessions
      .map((s, index) => JSON.stringify({ id: `ses_${id}_${index}`, scenarioId: 'anchored', ...s }))
      .join('\n'),
  );
  return dir;
}

writeRun('mixed', 'run_a', {
  startedAt: '2026-01-30T23:00:00.000Z',
  judgeModel: 'some/judge-1',
  sessions: [
    { outcome: 'success', judgement: judgement(true, 5) },
    { outcome: 'gave_up', outcomeReason: 'patience exhausted', judgement: judgement(true, 3) },
    { outcome: 'success', judgement: judgement(false, 2) },
    { outcome: 'gave_up', judgement: judgement(false, 1) },
    // Started after midnight UTC on the first of the next month: counted by its own date.
    { startedAt: '2026-02-01T00:10:00.000Z', outcome: 'success', judgement: judgement(false, 2) },
    { outcome: 'success' },
    { status: 'failed', error: 'run time cap reached' },
    { scenarioId: 'judged', outcome: 'success', judgement: judgement(true) },
  ],
});
writeRun('mixed', 'run_b', {
  startedAt: '2026-02-10T08:00:00.000Z',
  judgeModel: 'some/judge-2',
  sessions: [{ outcome: 'max_steps', judgement: judgement(true, 4) }],
});
writeRun('mixed', 'run_fake', {
  startedAt: '2026-02-11T08:00:00.000Z',
  judgeModel: 'fake/model-1',
  sessions: [{ outcome: 'gave_up', judgement: judgement(true, 5) }],
});

const period = (r, name) => r.periods.find((p) => p.period === name);

describe('periodOf', () => {
  it('names a month, a day, and a week by its Monday, in UTC', () => {
    assert.equal(periodOf('2026-12-18T10:00:00.000Z', 'month'), '2026-12');
    assert.equal(periodOf('2026-12-18T10:00:00.000Z', 'day'), '2026-12-18');
    assert.equal(periodOf('2026-12-18T10:00:00.000Z', 'week'), 'week of 2026-12-14');
    assert.equal(periodOf('2026-12-14T00:00:00.000Z', 'week'), 'week of 2026-12-14');
    assert.equal(periodOf('2026-12-13T23:59:59.000Z', 'week'), 'week of 2026-12-07');
    assert.equal(periodOf(undefined), 'unknown');
  });
});

describe('report', () => {
  const r = report([join(out, 'mixed')]);

  it('counts each direction over its own denominator, by the session date', () => {
    const jan = period(r, '2026-01');
    assert.deepEqual(
      [
        jan.judged,
        jan.judgePassed,
        jan.passedOutcomeFailed,
        jan.judgeFailed,
        jan.failedOutcomePassed,
      ],
      [4, 2, 1, 2, 1],
    );
    const feb = period(r, '2026-02');
    assert.deepEqual(
      [
        feb.judged,
        feb.judgePassed,
        feb.passedOutcomeFailed,
        feb.judgeFailed,
        feb.failedOutcomePassed,
      ],
      [2, 1, 1, 1, 1],
    );
    assert.deepEqual(r.total, {
      judged: 6,
      judgePassed: 3,
      passedOutcomeFailed: 2,
      judgeFailed: 3,
      failedOutcomePassed: 2,
    });
    assert.equal(r.dominant, 'tied');
    assert.deepEqual(r.leftOut, { judgeDecided: 1, noOutcome: 1, notJudged: 1 });
  });

  it('keeps a scripted judge out of every count and says so in the row', () => {
    assert.equal(r.runsRead, 3);
    assert.equal(r.runsCounted, 2);
    assert.equal(period(r, '2026-02').runsScripted, 1);
    assert.match(render(r), /2026-02\s+1 \(\+1 scripted\)/);
  });

  it('dates a change of judge model from the runs themselves', () => {
    assert.equal(r.changes.length, 1);
    assert.equal(r.changes[0].kind, 'model');
    assert.equal(r.changes[0].date, '2026-02-10');
    assert.match(r.changes[0].what, /some\/judge-1 -> some\/judge-2/);
    assert.deepEqual(period(r, '2026-02').changes, ['c1']);
  });

  it('applies one floor to every period, and shows every floor on the same sessions', () => {
    const at4 = report([join(out, 'mixed')], { floor: 4 });
    assert.equal(at4.judgePassed, 'judge success and satisfaction >= 4');
    // The satisfaction-3 pass of January is now a judge failure that the outcome agrees with.
    assert.deepEqual(
      [period(at4, '2026-01').passedOutcomeFailed, period(at4, '2026-01').judgePassed],
      [0, 1],
    );
    const floor4 = r.floors.find((f) => f.floor === 4);
    assert.deepEqual(
      [
        floor4.passedOutcomeFailed,
        floor4.judgePassed,
        floor4.failedOutcomePassed,
        floor4.judgeFailed,
      ],
      [
        at4.total.passedOutcomeFailed,
        at4.total.judgePassed,
        at4.total.failedOutcomePassed,
        at4.total.judgeFailed,
      ],
    );
    for (const f of r.floors) assert.equal(f.judgePassed + f.judgeFailed, 6);
  });

  it('gives a period with a change and no run a row of its own', () => {
    const changes = [
      { date: '2025-11-03', kind: 'prompt', commit: null, what: 'x', source: 'log' },
    ];
    const withChange = report([join(out, 'mixed')], { changes });
    assert.equal(withChange.periods[0].period, '2025-11');
    assert.equal(withChange.periods[0].judged, 0);
    assert.deepEqual(withChange.periods[0].changes, ['c1']);
    assert.match(render(withChange), /2025-11\s+0\s+-\s+0\s+0 of 0\s+0 of 0\s+c1/);
  });

  it('groups by week', () => {
    const weekly = report([join(out, 'mixed')], { by: 'week' });
    assert.deepEqual(
      weekly.periods.map((p) => p.period),
      ['week of 2026-01-26', 'week of 2026-02-09'],
    );
    assert.equal(weekly.periods[0].judged, 5);
  });
});

describe('the committed fixture run', () => {
  it('prints an empty sample as undefined, never as 0%', () => {
    const r = report([join(REPO_ROOT, 'examples', 'run-report')], {
      changes: readChanges(REPO_CHANGES),
    });
    assert.equal(r.runsCounted, 0);
    assert.equal(r.overruled.rate, null);
    assert.equal(r.dominant, null);
    const text = render(r);
    assert.match(text, /overruled either way: undefined \(0 of 0\)/);
    assert.match(text, /Neither direction dominates an empty set/);
    assert.doesNotMatch(text, /0\.0%/);
  });
});

describe('the invented example', () => {
  const changes = readChanges(INVENTED_CHANGES);

  it('shows the same January and February at a fixed reading, whichever floor is fixed', () => {
    for (const floor of [0, 4]) {
      const r = report([INVENTED], { floor, changes });
      const cells = (name) => {
        const p = period(r, name);
        return [p.judgePassed, p.passedOutcomeFailed, p.judgeFailed, p.failedOutcomePassed];
      };
      assert.deepEqual(cells('2026-01'), cells('2026-02'));
      assert.ok(
        period(r, '2026-03').failedOutcomePassed < period(r, '2026-02').failedOutcomePassed,
      );
    }
  });

  it('reproduces the numbers in docs/judge-overrules.md', () => {
    const plain = report([INVENTED], { changes });
    const at4 = report([INVENTED], { floor: 4, changes });
    const fa = (r, name) =>
      `${period(r, name).failedOutcomePassed} of ${period(r, name).judgeFailed}`;
    assert.deepEqual(
      ['2026-01', '2026-02', '2026-03'].map((m) => fa(plain, m)),
      ['1 of 3', '1 of 3', '0 of 3'],
    );
    assert.deepEqual(
      ['2026-01', '2026-02', '2026-03'].map((m) => fa(at4, m)),
      ['4 of 7', '4 of 7', '1 of 4'],
    );
    assert.deepEqual(period(plain, '2026-02').changes, ['c2']);
  });
});

describe('the change log', () => {
  it('parses, with a known kind and a date on every row', () => {
    const changes = readChanges(REPO_CHANGES);
    assert.ok(changes.length > 0);
    for (const c of changes) assert.ok(CHANGE_KINDS.includes(c.kind));
    assert.deepEqual(
      changes.map((c) => c.date),
      changes.map((c) => c.date).sort(),
    );
  });

  it('refuses a row without a date or with an unknown kind', () => {
    const file = join(out, 'bad.jsonl');
    writeFileSync(file, '{"date":"March","kind":"prompt","what":"x"}\n');
    assert.throws(() => readChanges(file), /date must be YYYY-MM-DD/);
    writeFileSync(file, '{"date":"2026-03-01","kind":"tuning","what":"x"}\n');
    assert.throws(() => readChanges(file), /kind must be one of/);
  });

  it('lists every commit that touches the judge source, when git has the history', (t) => {
    let shallow;
    try {
      shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return t.skip('not a git checkout');
    }
    if (shallow !== 'false') return t.skip('shallow clone: the history is not here');
    const result = checkChanges(readChanges(REPO_CHANGES));
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.wrongDate, []);
  });

  it('reports a commit the log lacks', (t) => {
    let result;
    try {
      result = checkChanges([]);
    } catch {
      return t.skip('git has no history here');
    }
    assert.ok(result.missing.length > 0);
  });
});
