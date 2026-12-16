#!/usr/bin/env node
// Regenerates the two run directories under runs/. Needs the workspace built (`pnpm install &&
// pnpm build`); nothing here calls a model or the network.
//
// Both runs go through the CLI's `runCommand` with the engine's offline fakes
// (`@agon/engine/fakes`), so the records are what `agon run` writes. The product is a made-up
// site whose invoice export is broken in the first run and works in the second. The second run
// also has a scenario the first one did not: a case filed after the fix.
//
// The dates are invented. The process clock is moved to the date given for each run before the
// run starts, and every timestamp in the records comes from that clock.
//
//   node examples/red-then-green/make-fixture.mjs
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Output, runCommand } from '../../packages/cli/dist/index.js';
import { FakeAdapter, FakeLlm } from '../../packages/engine/dist/fakes/index.js';

const here = dirname(fileURLToPath(import.meta.url));

// One page and one button per scenario; the button either records the success event or fails.
const ROUTES = {
  '/invoices': { button: 'Export invoices', event: 'invoices_exported' },
  '/projects': { button: 'Create project', event: 'project_created' },
  '/team': { button: 'Invite teammate', event: 'teammate_invited' },
};

const site = (broken) => ({
  pages: {
    ...Object.fromEntries(
      Object.entries(ROUTES).map(([path, { button }]) => [
        path,
        () => ({
          title: button,
          text: `${button}.`,
          interactive: [{ ref: 'e1', role: 'button', name: button, disabled: false }],
        }),
      ]),
    ),
    '/done': () => ({ title: 'Done', text: 'Done.', interactive: [] }),
  },
  act(state, action) {
    if (action.type !== 'click') return {};
    const error = broken[state.url];
    if (error !== undefined) return { ok: false, error, pageErrors: [error] };
    const { event } = ROUTES[state.url];
    const timestamp = new Date().toISOString();
    return {
      url: '/done',
      drafts: [{ timestamp, event, source: 'intercepted', provider: 'posthog', properties: {} }],
    };
  },
});

// The user clicks the button, tries once more if it fails, then gives up.
const makeUser = () => {
  const clicks = {};
  return ({ path }) => {
    const base = { perception: 'One button.', feeling: 'neutral', progress: 'none' };
    if (path === '/done')
      return { ...base, thinking: 'It worked.', action: { type: 'done', reason: 'It worked.' } };
    clicks[path] = (clicks[path] ?? 0) + 1;
    if (clicks[path] > 2) {
      const reason = 'The button failed twice.';
      return {
        ...base,
        thinking: reason,
        feeling: 'frustrated',
        action: { type: 'give_up', reason },
      };
    }
    return { ...base, thinking: 'Click it.', action: { type: 'click', ref: 'e1' } };
  };
};

const SCENARIOS = {
  'export-invoices':
    '{ goal: Export my invoices., startPath: /invoices, success: event:invoices_exported }',
  'create-project':
    '{ goal: Create a project., startPath: /projects, success: event:project_created }',
  'invite-teammate':
    '{ goal: Invite a teammate., startPath: /team, success: event:teammate_invited }',
};

// Seed 15 draws each scenario exactly once in both runs (checked below).
const config = (ids) => `version: 1
name: red-then-green-fixture
target:
  kind: web
  variants:
    control: { url: 'http://app.test' }
  capture: { analytics: [posthog], screenshots: never }
personas:
  - id: bookkeeper
    name: Bookkeeper
    summary: You have one thing to do and try twice.
    traits: { role: owner, patience: 1, attention: 0.9 }
population: { seed: 15, size: ${ids.length}, personas: [{ use: bookkeeper }], traitJitter: 0 }
scenarios:
${ids.map((id) => `  - { id: ${id}, ${SCENARIOS[id].slice(2)}`).join('\n')}
metrics:
  - { id: steps, type: steps, primary: true }
defaults: { model: fake/model-1, temperature: 0 }
`;

const RUNS = [
  {
    at: '2026-11-03T09:00:00.000Z',
    scenarios: ['export-invoices', 'create-project'],
    broken: { '/invoices': 'Export failed: 500 from /api/invoices/export' },
  },
  {
    at: '2026-11-17T09:00:00.000Z',
    scenarios: ['export-invoices', 'create-project', 'invite-teammate'],
    broken: {},
  },
];

const RealDate = Date;
function moveClockTo(iso) {
  const offset = RealDate.parse(iso) - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...args);
    }
    static now() {
      return RealDate.now() + offset;
    }
  };
}

const tmp = mkdtempSync(join(tmpdir(), 'agon-red-then-green-'));
const outDir = join(tmp, 'agon-out');
for (const run of RUNS) {
  writeFileSync(join(tmp, 'agon.yaml'), config(run.scenarios));
  moveClockTo(run.at);
  const code = await runCommand(
    new Output({ json: true }, () => {}),
    { file: join(tmp, 'agon.yaml'), out: outDir },
    { llm: new FakeLlm(makeUser()), adapter: new FakeAdapter(site(run.broken)) },
  );
  globalThis.Date = RealDate;
  if (code !== 0) throw new Error(`run failed with exit code ${code}`);
}

const runIds = readdirSync(outDir).filter((name) => name.startsWith('run_'));
for (const id of runIds) {
  const drawn = readFileSync(join(outDir, id, 'sessions.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).scenarioId);
  if (new Set(drawn).size !== drawn.length) throw new Error(`a scenario was drawn twice: ${drawn}`);
}
rmSync(join(here, 'runs'), { recursive: true, force: true });
for (const id of runIds) cpSync(join(outDir, id), join(here, 'runs', id), { recursive: true });
rmSync(tmp, { recursive: true });
process.stdout.write(
  `${runIds.map((id) => join('examples/red-then-green/runs', id)).join('\n')}\n`,
);
