#!/usr/bin/env node
// Regenerates the history beside this file: `runs/` (an output directory) and `.agon/ledger/`.
// Needs the workspace built (`pnpm install && pnpm build`); nothing here calls a model or the
// network. Run ids and timestamps change on every regeneration, so the README's sample output
// has to be pasted again afterwards.
//
// Six runs of one sample through the CLI's `runCommand`, with the engine's offline fakes
// (`@agon/engine/fakes`), so the records and the ledger are what `agon run` writes. A row of the
// report is one variant on one scenario. In three of the runs one row is served a form whose
// submit button fails. Afterwards the directories of the two oldest runs are removed, the way an
// operator clears an output directory; the ledger, which lives beside it, keeps their rows.
//
//   node examples/prior-failure/make-fixture.mjs
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Output, runCommand } from '../../packages/cli/dist/index.js';
import {
  FakeAdapterSession,
  FakeLlm,
  happyUser,
  ledgerlySite,
} from '../../packages/engine/dist/fakes/index.js';

const here = dirname(fileURLToPath(import.meta.url));

// Oldest first. `broken` names the row whose form fails in that run; `kept: false` marks the runs
// whose directories are removed at the end.
const RUNS = [
  { variants: ['control', 'short-form'], broken: 'short-form|sign-up', kept: false },
  { variants: ['control', 'short-form'], broken: null, kept: false },
  { variants: ['control', 'guided'], broken: 'guided|sign-up', kept: true },
  { variants: ['control', 'guided'], broken: 'control|sign-up', kept: true },
  { variants: ['control', 'guided'], broken: null, kept: true },
  { variants: ['control', 'short-form', 'guided'], broken: null, kept: true },
];

// The two scenarios start on different pages, which is how the adapter tells them apart.
const SCENARIO_BY_START = { '/': 'sign-up', '/pricing': 'first-project' };

/** Ledgerly with a "Create account" button that fails on every click. */
const brokenSignup = {
  pages: ledgerlySite.pages,
  act(state, action) {
    if (state.url === '/signup' && action.type === 'click' && action.ref === 'e12') {
      return { ok: false, error: 'request failed', pageErrors: ['TypeError: boom'] };
    }
    return ledgerlySite.act(state, action);
  },
};

class RowAdapter {
  kind = 'web';
  constructor(broken) {
    this.broken = broken;
  }
  async open(variant, options) {
    const row = `${options.variant}|${SCENARIO_BY_START[options.startPath]}`;
    const site = row === this.broken ? brokenSignup : ledgerlySite;
    return new FakeAdapterSession(site, variant.url ?? 'http://fake.test', options);
  }
}

const config = `version: 1
name: prior-failure-fixture
target:
  kind: web
  variants:
    control: { url: 'http://control.test' }
    short-form: { url: 'http://short-form.test' }
    guided: { url: 'http://guided.test' }
  capture: { analytics: [posthog], screenshots: never }
personas:
  - id: eager
    name: Eager user
    summary: You want this to work.
    traits: { role: owner, patience: 0.9, attention: 0.9 }
population: { seed: 3, size: 18, personas: [{ use: eager }], traitJitter: 0 }
scenarios:
  - id: sign-up
    goal: Create an account.
    startPath: /
    success: event:signup_completed
    maxSteps: 12
    budgetUsd: 1
  - id: first-project
    goal: Find the pricing, then sign up and create a project.
    startPath: /pricing
    success: event:project_created
    maxSteps: 12
    budgetUsd: 1
metrics:
  - { id: signed_up, type: conversion, event: signup_completed, primary: true }
defaults: { model: fake/model-1, temperature: 0 }
`;

const tmp = mkdtempSync(join(tmpdir(), 'agon-prior-failure-'));
writeFileSync(join(tmp, 'agon.yaml'), config);
const outDir = join(tmp, 'runs');
const made = [];
for (const run of RUNS) {
  const before = new Set(existsSync(outDir) ? readdirSync(outDir) : []);
  const code = await runCommand(
    new Output({ json: true }, () => {}),
    { file: join(tmp, 'agon.yaml'), out: outDir, variants: run.variants },
    { llm: new FakeLlm(happyUser), adapter: new RowAdapter(run.broken) },
  );
  const runId = (existsSync(outDir) ? readdirSync(outDir) : []).find(
    (name) => name.startsWith('run_') && !before.has(name),
  );
  if (code !== 0 || runId === undefined) throw new Error(`run failed with exit code ${code}`);
  made.push({ ...run, runId });
  // Run directories are ordered by the start time in run.json; keep the runs a moment apart.
  await new Promise((resolve) => setTimeout(resolve, 1100));
}

rmSync(join(here, 'runs'), { recursive: true, force: true });
rmSync(join(here, '.agon'), { recursive: true, force: true });
for (const run of made) {
  if (!run.kept) continue;
  // The report reads only run.json and sessions.jsonl; steps, events and the manifest are left out.
  for (const file of ['run.json', 'sessions.jsonl']) {
    cpSync(join(outDir, run.runId, file), join(here, 'runs', run.runId, file));
  }
}
cpSync(join(tmp, '.agon', 'ledger'), join(here, '.agon', 'ledger'), { recursive: true });
rmSync(tmp, { recursive: true });

for (const run of made) {
  process.stdout.write(
    `${run.runId}  ${run.kept ? 'kept   ' : 'removed'}  ${run.variants.join(', ')}${run.broken === null ? '' : `  (broken: ${run.broken.replace('|', ' on ')})`}\n`,
  );
}
