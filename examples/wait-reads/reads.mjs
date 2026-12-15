#!/usr/bin/env node
// Lists every attempt a recorded session made, failed ones included, with its time and outcome.
//
//   node examples/wait-reads/reads.mjs                      # the run directory beside this file
//   node examples/wait-reads/reads.mjs ./agon-out/run_abc   # any run directory of the JSONL sink
//   node examples/wait-reads/reads.mjs --json
//
// Reads `sessions.jsonl` and `steps.jsonl` (see docs/run-termination.md, "What the record keeps
// while a session waits"). One line per step: when it started, how long it took, what the
// simulated user did and what came back. Needs only Node.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const json = args.includes('--json');
const given = args.find((arg) => !arg.startsWith('--'));
const here = dirname(fileURLToPath(import.meta.url));

function runDir() {
  if (given !== undefined) return resolve(given);
  const fixture = readdirSync(here).find((name) => name.startsWith('run_'));
  if (fixture === undefined) throw new Error(`no run_* directory beside ${here}`);
  return join(here, fixture);
}

function readJsonl(path) {
  if (!existsSync(path)) throw new Error(`${path} does not exist`);
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function describe(action) {
  switch (action.type) {
    case 'wait':
      return `wait ${action.ms} ms`;
    case 'tool_call':
      return `tool_call ${action.ref}`;
    case 'done':
    case 'give_up':
      return action.type;
    default:
      return [action.type, action.ref ?? action.url ?? action.key ?? action.direction]
        .filter((part) => part !== undefined)
        .join(' ');
  }
}

let dir;
let sessions;
let steps;
try {
  dir = runDir();
  sessions = readJsonl(join(dir, 'sessions.jsonl'));
  steps = readJsonl(join(dir, 'steps.jsonl'));
} catch (error) {
  process.stderr.write(`${error.message}\nusage: node reads.mjs [run dir] [--json]\n`);
  process.exit(1);
}

const report = sessions.map((session) => {
  const own = steps
    .filter((step) => step.sessionId === session.id)
    .sort((a, b) => a.index - b.index);
  const started = Date.parse(session.startedAt);
  return {
    session: session.id,
    variant: session.variant,
    outcome: session.outcome ?? null,
    steps: own.length,
    failed: own.filter((step) => !step.result.ok).length,
    attempts: own.map((step) => ({
      step: step.index + 1,
      startedAt: step.startedAt,
      offsetMs: Date.parse(step.startedAt) - started,
      durationMs: step.durationMs,
      action: describe(step.decision.action),
      ok: step.result.ok,
      error: step.result.error ?? null,
    })),
  };
});

if (json) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  for (const entry of report) {
    process.stdout.write(
      `${entry.session} ${entry.variant} → ${entry.outcome ?? 'no outcome'}: ${entry.steps} steps recorded, ${entry.failed} failed\n\n`,
    );
    const rows = [
      ['step', 'started', 'took', 'action', 'result'],
      ...entry.attempts.map((a) => [
        String(a.step),
        `${a.startedAt} (+${a.offsetMs} ms)`,
        `${a.durationMs} ms`,
        a.action,
        a.ok ? 'ok' : `failed: ${a.error}`,
      ]),
    ];
    const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
    for (const row of rows) {
      process.stdout.write(
        `${row
          .map((cell, i) => cell.padEnd(widths[i]))
          .join('  ')
          .trimEnd()}\n`,
      );
    }
    process.stdout.write('\n');
  }
}
