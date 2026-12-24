// Exercises scripts/blind-judge.mjs on a copy of the recorded run in examples/blind-judge, with a
// scripted judge in place of a model. The verdicts are scripted and are not measurements.
// Run with `node --test scripts/blind-judge.test.mjs`; needs `pnpm build`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { ARMS_FILE, judgeRun, messages, plan, trailer } from './blind-judge.mjs';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(REPO_ROOT, 'scripts', 'blind-judge.mjs');
const EXAMPLE = join(REPO_ROOT, 'examples', 'blind-judge');
const RUN = readdirSync(EXAMPLE).find((name) => name.startsWith('run_'));
const engine = await import(join(REPO_ROOT, 'packages', 'engine', 'dist', 'index.js'));
const { FakeLlmClient } = await import(join(REPO_ROOT, 'packages', 'llm', 'dist', 'index.js'));

const work = mkdtempSync(join(tmpdir(), 'blind-judge-'));
after(() => rmSync(work, { recursive: true, force: true }));

/** A copy of the example run without its judge-arms.jsonl. */
function freshRun(name) {
  const dir = join(work, name, RUN);
  cpSync(join(EXAMPLE, RUN), dir, { recursive: true });
  rmSync(join(dir, ARMS_FILE));
  return dir;
}

const readRows = (dir) =>
  readFileSync(join(dir, ARMS_FILE), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

/** Told the outcome, repeats it; not told, calls every session a success. */
function peekingJudge() {
  return new FakeLlmClient((call) => {
    const told = /\n\nSESSION ENDED: (\w+)/.exec(call.messages.at(-1).content);
    return {
      success: told ? told[1] === 'success' : true,
      satisfaction: 4,
      frustration: 1,
      confidence: 0.8,
      summary: told ? 'Repeated the outcome.' : 'Looked done.',
    };
  });
}

function cli(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { code: r.status, text: r.stdout + r.stderr };
}

describe('blind-judge', () => {
  it('rebuilds two messages that differ in the trailer and in nothing else', () => {
    const planned = plan(freshRun('messages'));
    assert.equal(planned.eligible.length, 6);
    for (const item of planned.eligible) {
      const text = messages(engine, item);
      assert.equal(text.informed, `${text.blind}\n\n${trailer(item.session)}`);
      assert.doesNotMatch(text.blind, /SESSION ENDED/);
      assert.doesNotMatch(text.blind, new RegExp(`\\b${item.session.outcome}\\b`));
      assert.match(text.blind, /\nFINAL PAGE:\nURL: /);
    }
  });

  it('judges each session in both arms through the engine judge and keeps both on one row', async () => {
    const dir = freshRun('judge');
    const llm = peekingJudge();
    const result = await judgeRun(dir, { engine, llm, model: 'fake/peeking-judge' });
    assert.equal(result.rows.length, 6);
    assert.equal(result.remaining, 0);
    assert.equal(llm.calls.length, 12);
    for (const call of llm.calls) {
      assert.equal(call.purpose, 'judge');
      assert.equal(call.temperature, 0);
      assert.equal(call.model, 'fake/peeking-judge');
    }
    assert.equal(llm.calls.filter((c) => /SESSION ENDED/.test(c.messages[0].content)).length, 6);
    const rows = readRows(dir);
    assert.equal(rows.length, 6);
    const sessions = new Map(
      readFileSync(join(dir, 'sessions.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .map((s) => [s.id, s]),
    );
    for (const row of rows) {
      const session = sessions.get(row.sessionId);
      assert.equal(row.trailer, trailer(session));
      assert.equal(row.informed.judgement.success, session.outcome === 'success');
      assert.equal(row.blind.judgement.success, true);
      assert.notEqual(row.informed.messageSha256, row.blind.messageSha256);
      assert.equal(typeof row.blind.judgement.usage.costUsd, 'number');
    }
  });

  it('skips sessions already judged, so a stopped pass can be run again', async () => {
    const dir = freshRun('resume');
    const first = await judgeRun(dir, { engine, llm: peekingJudge(), model: 'fake/j', limit: 2 });
    assert.equal(first.rows.length, 2);
    assert.equal(first.remaining, 4);
    const second = await judgeRun(dir, { engine, llm: peekingJudge(), model: 'fake/j' });
    assert.equal(second.leftOut.alreadyJudged, 2);
    assert.equal(second.rows.length, 4);
    assert.equal(new Set(readRows(dir).map((r) => r.sessionId)).size, 6);
  });

  it('writes no row for a session whose second judgement failed', async () => {
    const dir = freshRun('half');
    let calls = 0;
    const llm = new FakeLlmClient(() => {
      calls += 1;
      if (calls === 4) throw new Error('provider down');
      return { success: true, satisfaction: 4, frustration: 1, confidence: 0.8, summary: 'ok' };
    });
    await assert.rejects(judgeRun(dir, { engine, llm, model: 'fake/j' }));
    assert.equal(readRows(dir).length, 1);
  });

  it('leaves out failed sessions, sessions without an outcome and sessions whose steps are not on record', () => {
    const dir = freshRun('left-out');
    const file = join(dir, 'sessions.jsonl');
    const sessions = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    sessions[0].status = 'failed';
    delete sessions[1].outcome;
    sessions[2].steps += 1;
    writeFileSync(file, sessions.map((s) => JSON.stringify(s)).join('\n'));
    const planned = plan(dir);
    assert.equal(planned.eligible.length, 3);
    assert.deepEqual(planned.leftOut, {
      judgeDecided: 0,
      noOutcome: 1,
      failed: 1,
      stepsMissing: 1,
      alreadyJudged: 0,
    });
  });

  it('calls no model for --dry-run and --messages, and refuses to judge without a spend limit', () => {
    const dry = cli([EXAMPLE, '--dry-run']);
    assert.equal(dry.code, 0);
    assert.match(dry.text, /6 session\(s\), 0 to judge twice .* left out: 6 already in judge-arms/);
    const dir = freshRun('cli');
    const id = readRows(join(EXAMPLE, RUN))[0].sessionId;
    const shown = cli([EXAMPLE, '--messages', id]);
    assert.equal(shown.code, 0);
    assert.match(shown.text, /=== informed \(sha256 [0-9a-f]{64}\)\nUSER: /);
    assert.equal(shown.text.match(/SESSION ENDED/g).length, 1);
    const unlimited = cli([dir]);
    assert.equal(unlimited.code, 1);
    assert.match(unlimited.text, /pass --max-usd/);
    const fake = cli([dir, '--max-usd', '1']);
    assert.equal(fake.code, 1);
    assert.match(fake.text, /offline fake \(fake\/model-1\)/);
  });

  it('matches the judge-arms.jsonl committed with the example on the message digests', () => {
    const committed = readRows(join(EXAMPLE, RUN));
    const planned = plan(freshRun('digests'));
    for (const item of planned.eligible) {
      const row = committed.find((r) => r.sessionId === item.session.id);
      const text = messages(engine, item);
      const digest = (t) => createHash('sha256').update(t).digest('hex');
      assert.equal(digest(text.blind), row.blind.messageSha256);
      assert.equal(digest(text.informed), row.informed.messageSha256);
    }
  });
});
