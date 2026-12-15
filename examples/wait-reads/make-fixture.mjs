#!/usr/bin/env node
// Regenerates the run directory beside this file. Needs the workspace built (`pnpm install &&
// pnpm build`); nothing here calls a model or the network.
//
// One simulated user waits on an external check: it reads the check's status, the read fails,
// it waits, reads again, and so on until the read succeeds. The site and the user are the
// engine's offline fakes (`@agon/engine/fakes`), run through the CLI's `runCommand`, so the
// records are what `agon run` writes.
//
//   node examples/wait-reads/make-fixture.mjs
import { mkdtempSync, readdirSync, rmSync, cpSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Output, runCommand } from '../../packages/cli/dist/index.js';
import { FakeAdapter, FakeLlm } from '../../packages/engine/dist/fakes/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The check: the first three reads fail, each differently; the fourth passes.
const READS = [
  { ok: false, error: 'status read failed: 503 from checks.example.test' },
  { ok: false, error: 'status read failed: timed out after 200 ms' },
  { ok: false, error: 'check still running (2 of 5 jobs finished)' },
  { ok: true },
];

const site = {
  pages: {
    '/release': () => ({
      title: 'Release 41',
      text: 'Release 41 is waiting on the external check "integration". Read its status to continue.',
      interactive: [{ ref: 'e1', role: 'button', name: 'Read check status', disabled: false }],
    }),
    '/released': () => ({
      title: 'Release 41',
      text: 'The check passed. Release 41 is out.',
      interactive: [],
    }),
  },
  reads: 0,
  act(state, action) {
    if (action.type !== 'click' || action.ref !== 'e1') return {};
    const read = READS[Math.min(this.reads++, READS.length - 1)];
    if (!read.ok) return { ok: false, error: read.error };
    return {
      url: '/released',
      drafts: [
        {
          timestamp: new Date().toISOString(),
          event: 'check_passed',
          source: 'intercepted',
          provider: 'posthog',
          properties: { check: 'integration' },
        },
      ],
    };
  },
};

// A fake adapter whose reads and waits take real time, so the timestamps in the record differ.
class SlowAdapter extends FakeAdapter {
  async open(variant, options) {
    const session = await super.open(variant, options);
    const act = session.act.bind(session);
    session.act = async (action) => {
      await sleep(action.type === 'wait' ? action.ms : 40);
      return act(action);
    };
    return session;
  }
}

// The user: read; after a failed read wait 300 ms, then read again.
let lastWasRead = false;
const poller = (prompt) => {
  const base = { perception: 'The release waits on a check.', feeling: 'neutral' };
  if (prompt.path === '/released') {
    return {
      ...base,
      thinking: 'It is out.',
      progress: 'progress',
      action: { type: 'done', reason: 'The check passed.' },
    };
  }
  if (lastWasRead) {
    lastWasRead = false;
    return {
      ...base,
      thinking: 'The read failed. Wait, then read again.',
      progress: 'none',
      action: { type: 'wait', ms: 300 },
    };
  }
  lastWasRead = true;
  return {
    ...base,
    thinking: 'Read the status of the check.',
    progress: 'none',
    action: { type: 'click', ref: 'e1' },
  };
};

const config = `version: 1
name: wait-reads-fixture
target:
  kind: web
  variants:
    control: { url: 'http://release.test' }
  capture: { analytics: [posthog], screenshots: never }
personas:
  - id: release-bot
    name: Release bot
    summary: You wait for the check and never give up.
    traits: { role: operator, patience: 1, attention: 0.9 }
population: { seed: 7, size: 1, personas: [{ use: release-bot }], traitJitter: 0 }
scenarios:
  - id: wait-for-check
    goal: Wait until the external check passes.
    startPath: /release
    success: event:check_passed
    maxSteps: 12
    budgetUsd: 1
metrics:
  - { id: released, type: conversion, event: check_passed, primary: true }
defaults: { model: fake/model-1, temperature: 0 }
`;

const tmp = mkdtempSync(join(tmpdir(), 'agon-wait-reads-'));
writeFileSync(join(tmp, 'agon.yaml'), config);
const outDir = join(tmp, 'agon-out');
const code = await runCommand(
  new Output({ json: true }, () => {}),
  { file: join(tmp, 'agon.yaml'), out: outDir },
  { llm: new FakeLlm(poller), adapter: new SlowAdapter(site) },
);
const runId = readdirSync(outDir).find((name) => name.startsWith('run_'));
if (code !== 0 || runId === undefined) throw new Error(`run failed with exit code ${code}`);

for (const name of readdirSync(here)) {
  if (name.startsWith('run_')) rmSync(join(here, name), { recursive: true });
}
cpSync(join(outDir, runId), join(here, runId), { recursive: true });
// A run that stopped early names its export path in run.json; keep the temporary directory out.
const runPath = join(here, runId, 'run.json');
writeFileSync(runPath, readFileSync(runPath, 'utf8').replaceAll(outDir, './agon-out'));
rmSync(tmp, { recursive: true });
process.stdout.write(`${join('examples/wait-reads', runId)}\n`);
