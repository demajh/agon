#!/usr/bin/env node
// A blind-judge control arm over a recorded run: every eligible session is judged twice by the
// engine's own judge, once with the `SESSION ENDED: <outcome> (<reason>)` trailer in the message
// (informed) and once without it (blind), and both judgements are kept on one row per session in
// `judge-arms.jsonl` beside `sessions.jsonl`. `scripts/judge-vs-outcome.mjs` then reports the two
// arms side by side. See docs/judge-vs-outcome.md.
//
//   node scripts/blind-judge.mjs <run dir | output dir>... --dry-run            # what would be judged; no model call
//   node scripts/blind-judge.mjs <run dir> --messages <session id>              # the two messages, as the judge would read them
//   node scripts/blind-judge.mjs <run dir | output dir>... --max-usd 2          # judge both arms, append to judge-arms.jsonl
//   node scripts/blind-judge.mjs <run dir> --model anthropic/<model> --limit 20 --max-usd 1
//
// Reads `run.json`, `sessions.jsonl` and `steps.jsonl` as the JSONL sink wrote them. The message is
// rebuilt from the record with the engine's `buildJudgeMessage`, and the calls go through
// `judgeSession` and the `@agon/llm` client, so the system prompt, schema and temperature (0) are
// the ones a run uses. The two arms of a session differ in the trailer and in nothing else. Needs
// the workspace built (`pnpm build`); `--dry-run` and `--messages` call no model, and judging needs
// the provider's key in the environment like `agon run`.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StepSchema } from '@agon/spec';

const ENGINE = new URL('../packages/engine/dist/index.js', import.meta.url);
const LLM = new URL('../packages/llm/dist/index.js', import.meta.url);

/** The file both judgements of a session are kept in, one row per session, beside `sessions.jsonl`. */
export const ARMS_FILE = 'judge-arms.jsonl';

const ANCHORED = new Set(['event', 'url', 'text', 'check']);

class Refusal extends Error {}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

/** A run directory as given, or every `run_*` directory under an output directory, by name. */
export function resolveRunDirs(dir) {
  const root = resolve(dir);
  if (existsSync(join(root, 'run.json'))) return [root];
  const runs = existsSync(root)
    ? readdirSync(root)
        .filter((name) => name.startsWith('run_') && existsSync(join(root, name, 'run.json')))
        .sort()
        .map((name) => join(root, name))
    : [];
  if (runs.length === 0)
    throw new Refusal(`no run.json in ${root} or in a run_* directory under it`);
  return runs;
}

/** The trailer the informed arm reads and the blind arm does not. */
export function trailer(session) {
  return `SESSION ENDED: ${session.outcome}${session.outcomeReason ? ` (${session.outcomeReason})` : ''}`;
}

/**
 * What a run directory offers the two arms: the sessions that can be judged twice, with the judge
 * input rebuilt from the record, and the sessions left out with the reason.
 *
 * A session is eligible when its scenario's criterion is anchored (`event`, `url`, `text`,
 * `check`), it reached an outcome, it did not fail, and `steps.jsonl` holds every step the session
 * row counts. The final page is the observation of the last recorded step. Sessions that already
 * have a row in `judge-arms.jsonl` are left out unless `includeJudged` is set.
 */
export function plan(runDir, { includeJudged = false } = {}) {
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  const sessions = readJsonl(join(runDir, 'sessions.jsonl'));
  const scenarios = new Map((run.config?.scenarios ?? []).map((s) => [s.id, s]));
  const stepsBySession = new Map();
  for (const row of readJsonl(join(runDir, 'steps.jsonl'))) {
    const step = StepSchema.parse(row);
    if (!stepsBySession.has(step.sessionId)) stepsBySession.set(step.sessionId, []);
    stepsBySession.get(step.sessionId).push(step);
  }
  const done = new Set(readJsonl(join(runDir, ARMS_FILE)).map((row) => row.sessionId));
  const eligible = [];
  const leftOut = {
    judgeDecided: 0,
    noOutcome: 0,
    failed: 0,
    stepsMissing: 0,
    alreadyJudged: 0,
  };
  for (const session of sessions) {
    const scenario = scenarios.get(session.scenarioId);
    if (!ANCHORED.has(scenario?.success?.type)) leftOut.judgeDecided += 1;
    else if (session.status === 'failed') leftOut.failed += 1;
    else if (session.outcome === undefined) leftOut.noOutcome += 1;
    else {
      const steps = (stepsBySession.get(session.id) ?? []).sort((a, b) => a.index - b.index);
      if (steps.length === 0 || steps.length !== session.steps) leftOut.stepsMissing += 1;
      else if (done.has(session.id) && !includeJudged) leftOut.alreadyJudged += 1;
      else
        eligible.push({
          session,
          input: {
            persona: session.persona,
            scenario,
            steps,
            finalObservation: steps.at(-1).observation,
          },
        });
    }
  }
  return {
    runId: run.id,
    runDir,
    judgeModel: run.config?.defaults?.judgeModel ?? run.config?.defaults?.model ?? null,
    sessions: sessions.length,
    eligible,
    leftOut,
  };
}

/** The two messages of one session. They differ in the trailer and the blank line before it. */
export function messages(engine, item) {
  const { session, input } = item;
  const blind = engine.buildJudgeMessage(input);
  const informed = engine.buildJudgeMessage({
    ...input,
    outcome: session.outcome,
    outcomeReason: session.outcomeReason,
  });
  if (informed !== `${blind}\n\n${trailer(session)}`)
    throw new Refusal(
      `${session.id}: the informed message is not the blind message plus the trailer; the engine's judge message has changed and this script must follow it`,
    );
  return { informed, blind };
}

/**
 * Judges up to `limit` eligible sessions of one run in both arms and appends one row per session to
 * `judge-arms.jsonl`. A row is written only when both arms returned, so a stop in between leaves
 * no half-judged session; sessions already in the file are skipped, so the command can be run again.
 */
export async function judgeRun(runDir, { engine, llm, model, limit = Infinity, now, log }) {
  const planned = plan(runDir);
  const judgeModel = model ?? planned.judgeModel;
  if (typeof judgeModel !== 'string') throw new Refusal(`${runDir}: no judge model; pass --model`);
  const rows = [];
  for (const item of planned.eligible.slice(0, limit)) {
    const { session, input } = item;
    const text = messages(engine, item);
    const deps = { llm, model: judgeModel, temperature: 0 };
    const informed = await engine.judgeSession(deps, {
      ...input,
      outcome: session.outcome,
      outcomeReason: session.outcomeReason,
    });
    const blind = await engine.judgeSession(deps, input);
    const row = {
      sessionId: session.id,
      runId: planned.runId,
      judgeModel,
      judgedAt: (now ?? (() => new Date()))().toISOString(),
      trailer: trailer(session),
      finalPage: 'observation of the last recorded step',
      informed: { judgement: informed, messageSha256: sha256(text.informed) },
      blind: { judgement: blind, messageSha256: sha256(text.blind) },
    };
    appendFileSync(join(runDir, ARMS_FILE), `${JSON.stringify(row)}\n`);
    rows.push(row);
    log?.(
      `${session.id}  outcome ${session.outcome}  informed ${informed.success ? 'success' : 'not success'}  blind ${blind.success ? 'success' : 'not success'}`,
    );
  }
  return { ...planned, judgeModel, rows, remaining: planned.eligible.length - rows.length };
}

function describePlan(p) {
  const out = Object.entries({
    'in scenarios where the judge decides the outcome': p.leftOut.judgeDecided,
    failed: p.leftOut.failed,
    'without an outcome': p.leftOut.noOutcome,
    'without their steps in steps.jsonl': p.leftOut.stepsMissing,
    [`already in ${ARMS_FILE}`]: p.leftOut.alreadyJudged,
  })
    .filter(([, n]) => n > 0)
    .map(([label, n]) => `${n} ${label}`);
  return `${p.runId}: ${p.sessions} session(s), ${p.eligible.length} to judge twice (judge model ${p.judgeModel ?? 'unknown'})${out.length > 0 ? `; left out: ${out.join(', ')}` : ''}`;
}

function usage(message) {
  process.stderr.write(
    `${message}\nusage: node scripts/blind-judge.mjs <run dir | output dir>... [--dry-run] [--messages <session id>] [--model <provider/model>] [--limit <n>] [--max-usd <usd>]\n`,
  );
  process.exit(1);
}

async function main(argv) {
  const dirs = [];
  const options = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--messages') options.messages = argv[++i];
    else if (arg === '--model') options.model = argv[++i];
    else if (arg === '--limit') {
      options.limit = Number(argv[++i]);
      if (!Number.isInteger(options.limit) || options.limit < 1)
        usage('--limit takes a positive integer');
    } else if (arg === '--max-usd') {
      options.maxUsd = Number(argv[++i]);
      if (!Number.isFinite(options.maxUsd) || options.maxUsd <= 0)
        usage('--max-usd takes a positive number');
    } else if (arg.startsWith('--')) usage(`unknown option ${arg}`);
    else dirs.push(arg);
  }
  if (dirs.length === 0) usage('missing run or output directory');
  if (!existsSync(ENGINE)) usage('the workspace is not built; run `pnpm build` first');
  try {
    const runDirs = [...new Set(dirs.flatMap(resolveRunDirs))];
    const engine = await import(ENGINE.href);
    if (options.messages !== undefined) {
      for (const runDir of runDirs) {
        const item = plan(runDir, { includeJudged: true }).eligible.find(
          (e) => e.session.id === options.messages,
        );
        if (item === undefined) continue;
        const text = messages(engine, item);
        process.stdout.write(
          `=== informed (sha256 ${sha256(text.informed)})\n${text.informed}\n\n=== blind (sha256 ${sha256(text.blind)})\n${text.blind}\n`,
        );
        return;
      }
      throw new Refusal(
        `${options.messages} is not a session to judge in the given run(s); --dry-run lists the counts and the reasons`,
      );
    }
    if (options.dryRun) {
      for (const runDir of runDirs) process.stdout.write(`${describePlan(plan(runDir))}\n`);
      return;
    }
    if (options.maxUsd === undefined)
      throw new Refusal(
        'judging calls a model twice per session; pass --max-usd <usd> as the hard stop on spend',
      );
    const { createLlmClient } = await import(LLM.href);
    const llm = createLlmClient({ maxCostUsd: options.maxUsd });
    for (const runDir of runDirs) {
      const planned = plan(runDir);
      const model = options.model ?? planned.judgeModel;
      if (typeof model === 'string' && model.startsWith('fake/'))
        throw new Refusal(
          `${planned.runId}: its judge model is the offline fake (${model}), which returns what a test scripted; pass --model <provider/model>`,
        );
      process.stdout.write(`${describePlan(planned)}\n`);
      const result = await judgeRun(runDir, {
        engine,
        llm,
        model,
        limit: options.limit,
        log: (line) => process.stdout.write(`  ${line}\n`),
      });
      process.stdout.write(
        `${result.runId}: ${result.rows.length} session(s) judged twice, ${result.remaining} remaining; rows appended to ${join(runDir, ARMS_FILE)}\n`,
      );
    }
    const totals = llm.totals();
    process.stdout.write(
      `${totals.calls} judge call(s), ${totals.inputTokens} input and ${totals.outputTokens} output tokens, $${totals.costUsd.toFixed(4)} spent\n`,
    );
  } catch (error) {
    if (error instanceof Refusal) usage(error.message);
    // A budget stop or a provider error: rows already appended stay, and the command can be run again.
    if (error instanceof Error && typeof error.code === 'string') {
      process.stderr.write(`${error.code}: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2));
