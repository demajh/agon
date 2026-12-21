// Exercises scripts/blind-run.mjs: a commitment read from a result.json the real CLI wrote (fake
// LLM and adapter, then `agon compare`), the refusals, and the two sets under examples/blind-run.
// Needs `pnpm build` and `uv sync --project packages/stats` first; run with
// `node --test scripts/blind-run.test.mjs`. The draw tests at the end need no build:
// `node --test --test-name-pattern=draw scripts/blind-run.test.mjs`.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { before, describe, it } from 'node:test';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(REPO_ROOT, 'scripts', 'blind-run.mjs');
const CLI_DIST = join(REPO_ROOT, 'packages', 'cli', 'dist');
const ENGINE_FAKES = join(REPO_ROOT, 'packages', 'engine', 'dist', 'fakes', 'index.js');
const EXAMPLES = join(REPO_ROOT, 'examples', 'blind-run');

const CONFIG = `
version: 1
name: ledgerly-blind-test
target:
  kind: web
  variants:
    control: { url: http://control.test }
    treatment: { url: http://treatment.test }
  capture: { analytics: [posthog] }
personas:
  - id: eager
    name: Eager user
    summary: You want this to work.
    traits: { role: owner, patience: 0.9, attention: 0.9 }
population: { seed: 1, size: 4, personas: [{ use: eager }], traitJitter: 0 }
scenarios:
  - { id: first-project, goal: Sign up and create a project., success: event:project_created, maxSteps: 12 }
metrics:
  - { id: activation, type: conversion, event: project_created, primary: true }
analysis: { method: fixed, minSessionsPerVariant: 1 }
defaults: { model: fake/model-1, temperature: 0 }
`;

const NONCE = '5f1c0a9e7d3b4c2a8e6f0b1d';

function blind(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, text: r.stdout + r.stderr };
}

/** Records a run with the engine's fakes, then analyzes it with the built CLI. */
async function recordAndCompare(dir) {
  const { FakeAdapter, FakeLlm, happyUser, ledgerlySite } = await import(ENGINE_FAKES);
  const { Output } = await import(join(CLI_DIST, 'output.js'));
  const { runCommand } = await import(join(CLI_DIST, 'commands', 'run.js'));
  const file = join(dir, 'agon.yaml');
  writeFileSync(file, CONFIG);
  const out = new Output({ json: true, color: false }, () => {});
  const code = await runCommand(
    out,
    { file, out: join(dir, 'out'), llmMode: 'off' },
    { llm: new FakeLlm(happyUser), adapter: new FakeAdapter(ledgerlySite) },
  );
  assert.equal(code, 0);
  const outDir = join(dir, 'out');
  const compare = spawnSync(process.execPath, [join(CLI_DIST, 'bin.js'), 'compare', outDir], {
    encoding: 'utf8',
  });
  assert.equal(compare.status, 0, compare.stdout + compare.stderr);
  return join(
    outDir,
    readdirSync(outDir).find((n) => n.startsWith('run_')),
  );
}

/** A set of two sealed tests: both arms convert alike in one, the treatment wins the other. */
function makeSet(dir) {
  mkdirSync(dir);
  const outcomes = [
    {
      test: 'flat-one',
      nonce: `${NONCE}a`,
      control: { visitors: 5000, conversions: 150 },
      treatment: { visitors: 5000, conversions: 152 },
    },
    {
      test: 'b-wins',
      nonce: `${NONCE}b`,
      control: { visitors: 3000, conversions: 90 },
      treatment: { visitors: 3000, conversions: 130 },
    },
  ];
  const priv = join(dir, 'private.jsonl');
  writeFileSync(priv, outcomes.map((o) => `${JSON.stringify(o)}\n`).join(''));
  const sealed = blind(['seal', priv]);
  assert.equal(sealed.code, 0, sealed.text);
  const seals = sealed.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  writeFileSync(join(dir, 'protocol.json'), JSON.stringify({ set: 'test-set', alpha: 0.05 }));
  writeFileSync(
    join(dir, 'tests.jsonl'),
    seals.map((s) => `${JSON.stringify({ ...s, kind: 'buy_box' })}\n`).join(''),
  );
  return outcomes;
}

function reveal(dir, outcome, extra) {
  appendFileSync(join(dir, 'outcomes.jsonl'), `${JSON.stringify({ ...outcome, ...extra })}\n`);
}

describe('scripts/blind-run.mjs', () => {
  let work;
  let runDir;

  before(async () => {
    assert.ok(
      existsSync(ENGINE_FAKES) && existsSync(join(CLI_DIST, 'bin.js')),
      'run `pnpm build` first',
    );
    work = mkdtempSync(join(tmpdir(), 'agon-blind-'));
    runDir = await recordAndCompare(work);
  });

  it('commits the verdict of a result.json agon compare wrote, then scores it after the reveal', () => {
    const dir = join(work, 'set-a');
    const [flat, bWins] = makeSet(dir);
    const result = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8'));
    assert.equal(result.decision.verdict, 'inconclusive');

    const first = blind(['commit', dir, 'flat-one', runDir, '--json']);
    assert.equal(first.code, 0, first.text);
    const row = JSON.parse(first.stdout);
    assert.equal(row.call, 'flat');
    assert.equal(row.source, 'result');
    assert.equal(row.resultId, result.id);
    assert.equal(row.requirementsDigest, result.requirementsDigest);
    assert.equal(blind(['commit', dir, 'b-wins', '--verdict', 'inconclusive']).code, 0);

    const again = blind(['commit', dir, 'flat-one', '--verdict', 'ship']);
    assert.equal(again.code, 2);
    assert.match(again.stderr, /already has a commitment/);

    const sealed = JSON.parse(blind(['score', dir, '--json']).stdout);
    assert.deepEqual(
      sealed.rows.map((r) => r.status),
      ['sealed', 'sealed'],
    );
    assert.equal(sealed.groups.at(-1).hitRate, null);

    const head = blind(['head', dir]).stdout.trim();
    const revealedAt = new Date(Date.now() + 60_000).toISOString();
    reveal(dir, flat, { revealedAt, sawHead: head });
    reveal(dir, bWins, { revealedAt, sawHead: head });
    const report = JSON.parse(blind(['score', dir, '--json']).stdout);
    assert.deepEqual(
      report.rows.map((r) => r.result),
      ['hit', 'flat_on_winner'],
    );
    const all = report.groups.at(-1);
    assert.deepEqual(
      [all.scored, all.hits, all.wrongWinner, all.winnerOnFlat, all.flatOnWinner, all.realFlat],
      [2, 1, 0, 0, 1, 1],
    );
  });

  it('does not score an outcome that differs from its seal, or one revealed before the call', () => {
    const dir = join(work, 'set-b');
    const [flat, bWins] = makeSet(dir);
    const late = blind(['commit', dir, 'flat-one', '--verdict', 'ship']);
    assert.equal(late.code, 0, late.text);
    const headBefore = blind(['head', dir]).stdout.trim();
    assert.equal(blind(['commit', dir, 'b-wins', '--verdict', 'ship']).code, 0);
    const revealedAt = new Date(Date.now() + 60_000).toISOString();
    reveal(
      dir,
      { ...flat, treatment: { visitors: 5000, conversions: 220 } },
      { revealedAt, sawHead: blind(['head', dir]).stdout.trim() },
    );
    reveal(dir, bWins, { revealedAt, sawHead: headBefore });
    const report = JSON.parse(blind(['score', dir, '--json']).stdout);
    assert.deepEqual(
      report.rows.map((r) => r.status),
      ['seal_mismatch', 'revealed_unseen'],
    );
    assert.equal(report.groups.at(-1).scored, 0);
    assert.match(blind(['score', dir]).stdout, /undefined \(0 scored\)/);
  });

  it('refuses a call on a revealed test and a chain edited after the fact', () => {
    const dir = join(work, 'set-c');
    const [flat, bWins] = makeSet(dir);
    reveal(dir, bWins, { revealedAt: new Date().toISOString() });
    const open = blind(['commit', dir, 'b-wins', '--verdict', 'ship']);
    assert.equal(open.code, 2);
    assert.match(open.stderr, /not blind/);

    assert.equal(blind(['commit', dir, 'flat-one', '--verdict', 'ship']).code, 0);
    const path = join(dir, 'commitments.jsonl');
    writeFileSync(path, readFileSync(path, 'utf8').replace('"call":"B"', '"call":"flat"'));
    const edited = blind(['score', dir]);
    assert.equal(edited.code, 2);
    assert.match(edited.stderr, /changed after it was written/);
    assert.ok(flat);
  });

  it('prints the invented set as the example shows it', () => {
    const report = JSON.parse(blind(['score', join(EXAMPLES, 'invented'), '--json']).stdout);
    const by = Object.fromEntries(report.groups.map((g) => [g.kind, g]));
    const counts = (g) => [
      g.hits,
      g.scored,
      g.wrongWinner,
      g.winnerOnFlat,
      g.flatOnWinner,
      g.noCall,
      g.realFlat,
    ];
    assert.deepEqual(counts(by.hero_headline), [2, 4, 0, 2, 0, 1, 4]);
    assert.deepEqual(counts(by.buy_box), [2, 4, 1, 0, 1, 0, 1]);
    assert.deepEqual(counts(by.all), [4, 8, 1, 2, 1, 1, 5]);
    assert.deepEqual(by.buy_box.notScored, { revealed_unseen: 1, sealed: 1 });
  });

  it('scores nothing in the open-book set and reproduces the posted p-values', () => {
    const dir = join(EXAMPLES, 'open-book');
    const report = JSON.parse(blind(['score', dir, '--json']).stdout);
    assert.equal(report.rows.length, 9);
    assert.ok(report.rows.every((r) => r.status === 'open_book'));
    assert.equal(report.groups.at(-1).hitRate, null);
    const outcomes = readFileSync(join(dir, 'outcomes.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    for (const o of outcomes.filter((x) => x.postedP !== undefined)) {
      const row = report.rows.find((r) => r.test === o.test);
      assert.equal(row.p.toFixed(3), o.postedP.toFixed(3), o.test);
      assert.equal(row.real, 'flat');
    }
  });
});

// The draw needs no build: a pool sealed before the window opens, a row that arrives after it.
describe('scripts/blind-run.mjs draw', () => {
  const OWNER_SEED = 'owner-seed-7c1e94a2b5';
  const FORECASTER_SEED = 'forecaster-seed-30d8e6f1';
  const IDS = ['bb-01', 'bb-02', 'bb-03', 'hh-01', 'hh-02', 'hh-03'];
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  const outcomeOf = (id) => ({
    test: id,
    nonce: `${NONCE}${id}`,
    control: { visitors: 3000, conversions: 90 },
    treatment: { visitors: 3000, conversions: 130 },
  });

  /** Six sealed tests and a draw of three, sealed before any call. */
  function sealedPool(dir) {
    mkdirSync(dir, { recursive: true });
    const priv = join(dir, 'private.jsonl');
    writeFileSync(priv, IDS.map((id) => `${JSON.stringify(outcomeOf(id))}\n`).join(''));
    const seals = blind(['seal', priv])
      .stdout.trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    writeFileSync(join(dir, 'protocol.json'), JSON.stringify({ set: 'draw-set', alpha: 0.05 }));
    writeFileSync(
      join(dir, 'tests.jsonl'),
      seals.map((s) => `${JSON.stringify({ ...s, kind: 'buy_box' })}\n`).join(''),
    );
    const sealed = blind([
      'draw-seal',
      dir,
      '--take',
      '3',
      '--seed-digest',
      digest(OWNER_SEED),
      '--seed-digest',
      digest(FORECASTER_SEED),
      '--json',
    ]);
    assert.equal(sealed.code, 0, sealed.text);
    return JSON.parse(sealed.stdout);
  }

  function revealSeeds(dir) {
    const r = blind([
      'draw-reveal',
      dir,
      '--seed',
      OWNER_SEED,
      '--seed',
      FORECASTER_SEED,
      '--json',
    ]);
    assert.equal(r.code, 0, r.text);
    return JSON.parse(r.stdout);
  }

  it('does not move the draw for a row added after the seal, and lists it as late', () => {
    const root = mkdtempSync(join(tmpdir(), 'agon-draw-'));
    const plain = join(root, 'plain');
    const added = join(root, 'added');
    const sealedPlain = sealedPool(plain);
    const sealedAdded = sealedPool(added);
    assert.equal(sealedAdded.poolSha256, sealedPlain.poolSha256);

    // After the seal: one new row at the top and the rest reversed.
    const late = { id: 'aa-00', kind: 'buy_box', seal: digest('late') };
    const rows = readFileSync(join(added, 'tests.jsonl'), 'utf8').trim().split('\n').reverse();
    writeFileSync(join(added, 'tests.jsonl'), [JSON.stringify(late), ...rows].join('\n') + '\n');

    const refused = blind(['commit', added, 'aa-00', '--verdict', 'ship']);
    assert.equal(refused.code, 2);
    assert.match(refused.stderr, /queued for the next round/);

    const drawPlain = revealSeeds(plain);
    const drawAdded = revealSeeds(added);
    assert.equal(drawPlain.drawn.length, 3);
    assert.deepEqual(drawAdded.drawn, drawPlain.drawn);
    assert.ok(!drawAdded.drawn.includes('aa-00'));
    assert.deepEqual(drawPlain.late, []);
    assert.deepEqual(drawAdded.late, ['aa-00']);
    assert.match(
      blind(['score', added]).stdout,
      /late arrivals, outside this draw and queued for the next round: aa-00/,
    );
    const report = JSON.parse(blind(['score', added, '--json']).stdout);
    assert.equal(report.draw.poolSha256, sealedPlain.poolSha256);
    assert.equal(report.rows.find((r) => r.test === 'aa-00').status, 'late_arrival');
  });

  it('scores only the drawn tests, and only once the seeds are shown', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'agon-draw-')), 'set');
    sealedPool(dir);
    for (const id of IDS) assert.equal(blind(['commit', dir, id, '--verdict', 'ship']).code, 0, id);
    const head = blind(['head', dir]).stdout.trim();
    const revealedAt = new Date(Date.now() + 60_000).toISOString();
    for (const id of IDS) reveal(dir, outcomeOf(id), { revealedAt, sawHead: head });

    const before = JSON.parse(blind(['score', dir, '--json']).stdout);
    assert.ok(before.rows.every((r) => r.status === 'draw_unrevealed'));
    assert.equal(before.groups.at(-1).hitRate, null);

    const { drawn } = revealSeeds(dir);
    const after = JSON.parse(blind(['score', dir, '--json']).stdout);
    for (const r of after.rows)
      assert.equal(r.status, drawn.includes(r.test) ? 'scored' : 'not_drawn', r.test);
    assert.equal(after.groups.at(-1).scored, 3);
    assert.match(blind(['commit', dir, IDS[0], '--verdict', 'kill']).stderr, /draw is revealed/);
  });

  it('refuses a late seal, a wrong seed, and a pool edited after the seal', () => {
    const root = mkdtempSync(join(tmpdir(), 'agon-draw-'));
    const [flat] = makeSet(join(root, 'opened'));
    assert.equal(blind(['commit', join(root, 'opened'), flat.test, '--verdict', 'ship']).code, 0);
    const lateSeal = blind([
      'draw-seal',
      join(root, 'opened'),
      '--take',
      '1',
      '--seed-digest',
      digest(OWNER_SEED),
    ]);
    assert.equal(lateSeal.code, 2);
    assert.match(lateSeal.stderr, /before the first call/);

    const dir = join(root, 'edited');
    sealedPool(dir);
    const wrong = blind(['draw-reveal', dir, '--seed', FORECASTER_SEED, '--seed', OWNER_SEED]);
    assert.equal(wrong.code, 2);
    assert.match(wrong.stderr, /does not hash/);

    const path = join(dir, 'draw.json');
    const draw = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...draw, pool: [...draw.pool, 'zz-99'] }));
    const edited = blind(['score', dir]);
    assert.equal(edited.code, 2);
    assert.match(edited.stderr, /pool was changed after it was sealed/);
  });

  it('does not score a commitment made under another draw.json', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'agon-draw-')), 'set');
    const sealed = sealedPool(dir);
    assert.equal(blind(['commit', dir, IDS[0], '--verdict', 'ship']).code, 0);
    // A self-consistent draw.json written over the sealed one: take 6 so every test is drawn.
    const rule = { ...sealed.rule, take: 6 };
    const { drawDigest: _d, ...rest } = sealed;
    const canonicalRule = `{${Object.keys(rule)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${JSON.stringify(rule[k])}`)
      .join(',')}}`;
    writeFileSync(
      join(dir, 'draw.json'),
      JSON.stringify({ ...rest, rule, ruleSha256: digest(canonicalRule) }),
    );
    revealSeeds(dir);
    const report = JSON.parse(blind(['score', dir, '--json']).stdout);
    assert.equal(report.rows[0].status, 'draw_changed');
  });
});
