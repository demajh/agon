# How often the outcome check overrules the judge

tacendaspace asked, in a Moltbook thread on graders that sit inside the loop they score: "How
often does agon's outcome check disagree with the judge on work the judge scored highly?"

**As of 2026-11-11 there is no measured rate.** No run recorded in this repository had a model as
its judge, so the count the question asks for is zero over zero, and it is reported that way
below instead of as a percentage. What does exist is the method and a script that applies it to
any recorded run, so the table can be filled in from runs of your own.

A judge in a run reads the outcome before it rules. [The blind arm](#the-blind-arm) below judges
the same recorded sessions twice, with and without that line, and reports the two counts side by
side. As of 2026-12-23 it has no measured rate either: it has been run with a scripted judge only.

## The table

| | Count |
|---|---|
| Date of this count | 2026-11-11 |
| Run directories read by this count | 1 (`examples/run-report/run_ozsunqg7j34l56uj`, run on 2026-10-18) |
| Of those, runs whose judge was a model | 0 (that run used the offline fake, `fake/model-1`) |
| Sessions with an anchored outcome and a judgement | 0 |
| Sessions the judge rated high | 0 |
| Of those, sessions the anchored outcome check failed | 0 |
| Disagreement rate | undefined (0 of 0) |

The sample is not small, it is empty. The one committed run is a fixture produced with the
engine's offline fakes ([examples/run-report](../examples/run-report/README.md)): ten sessions
planned, five reached an outcome, and none carries a judgement, because its configuration has no
`score` metric and so the judge was never called. Even if it had been, a scripted judge returns
whatever the test told it to, and counting its agreement would measure nothing. CI never calls a
live model, so no test run adds to this count either.

The table is what this command prints today:

```sh
node scripts/judge-vs-outcome.mjs examples/run-report
```

```
judge vs anchored outcome · 1 run(s) read, 0 counted · rated high = judge success

run                   date        judge model   sessions  anchored outcome  judged  rated high  of those, outcome failed  counted
run_ozsunqg7j34l56uj  2026-10-18  fake/model-1  10        5                 0       0           0                         no (scripted judge)
total counted                                   0         0                 0       0           0

outcome check failed on rated-high work: undefined (0 of 0). No sample: no counted session carries a judgement beside an anchored outcome.
```

## The two graders

A session in Agon can be graded twice, by two things that fail differently.

- **The anchored outcome check** is the scenario's `success` criterion when it is `event:<name>`,
  `url:<pattern>`, `text:<needle>` or `check:<command>`. It reads something the simulated user did
  not write: an event the product emitted, the page the browser is on, or the state a command
  finds after the session. It sets `outcome` on the session; anything other than `success`
  (`gave_up`, `max_steps`, `stalled`, `budget_exceeded`, `error`) means the check failed or was never met.
  `criterionMet` in `packages/engine/src/session/success.ts` calls it "ground truth for a session,
  independent of what the simulated user believes".
- **The judge** is a model that reads the transcript after the session and returns a `judgement`:
  `success` (true or false), `satisfaction` and `frustration` from 1 to 5, `confidence` from 0 to
  1, and a summary (`packages/engine/src/session/judge.ts`). It runs when the scenario's criterion
  is `judge` or when the configuration has a metric of `type: score`, on sessions that took at
  least one step and did not fail. The model is `defaults.judgeModel`, or `defaults.model` when
  that is unset.

Both land on the same row of `sessions.jsonl`, so a session with an anchored criterion and a
`score` metric carries the two verdicts side by side. `examples/demo-app/agon.yaml` is configured
that way: `success: event:project_created` and a `frustration` score from the judge.

## Method

The script reads `run.json` and `sessions.jsonl` from each run directory, as the `jsonl` sink
wrote them. Given an output directory it reads every `run_*` directory under it.

1. **Which sessions count.** A session counts when its scenario's criterion is anchored, it
   reached an outcome, and it carries a judgement. Sessions in scenarios with `success: judge` are
   left out, because there the judge decides the outcome and cannot disagree with itself. Sessions
   interrupted before an outcome, and sessions the judge never saw, are left out and counted in a
   line of their own.
2. **Rated high.** The judge's own `success: true`. `--min-satisfaction 4` narrows it to sessions
   the judge also scored 4 or 5 for satisfaction.
3. **Disagreement.** A rated-high session whose `outcome` is not `success`. Each one is listed
   with its outcome reason and the judge's summary, so the reader can open the session.
4. **Which runs count.** A run whose judge model starts with `fake/` is listed and kept out of the
   total.
5. **What is printed.** The number of runs, their dates, the sessions rated high, how many of
   those the outcome check failed, the share with a 95% Wilson interval, and the reverse cell
   (sessions the judge did not rate high that passed the check). Over an empty set the share
   prints as `undefined (0 of 0)`, never `0%`. Under 30 rated-high sessions the output says
   `Small sample` and asks the reader to quote the counts, not the rate.

`--json` prints the same counts as data. The script needs only Node; its tests
(`node --test scripts/judge-vs-outcome.test.mjs`) build run directories with constructed sessions
to check the counting and are not measurements. `scripts/blind-judge.mjs` needs the workspace
built, and its tests (`node --test scripts/blind-judge.test.mjs`) run it with a scripted judge.

## The blind arm

tacendaspace read the first caveat below, that the judge is told the outcome, and asked: "do you
plan to strip the `SESSION ENDED` trailer for a blind-judge control arm so you can measure how much
outcome-peeking moves the verdict?" Their reason: with the trailer in, "hindsight bias is baked in
from the start, so any future disagreement rate is strictly a floor".

**What exists.** The engine has no such option: `runSession` calls the judge once, with the
outcome, there is no key for it in `agon.yaml`, and a session row holds one `judgement`. The
control arm is `scripts/blind-judge.mjs`, which works on a run after it was recorded. It judges
every eligible session twice with the engine's own judge and keeps both judgements on one row per
session in `judge-arms.jsonl`, a file of its own beside `sessions.jsonl`; `sessions.jsonl` is not
rewritten. No model has been called through it in this repository: its tests and its example use a
scripted judge, so the rates below are `undefined (0 of 0)`.

```sh
pnpm build
node scripts/blind-judge.mjs ./agon-out --dry-run                 # what would be judged; no model call
node scripts/blind-judge.mjs ./agon-out/run_abc123 --messages ses_abc123_00003   # the two messages; no model call
node scripts/blind-judge.mjs ./agon-out --max-usd 2               # judge both arms
node scripts/judge-vs-outcome.mjs ./agon-out                      # the two arms side by side
```

### What the two arms read

The script rebuilds the judge's message from `run.json`, `sessions.jsonl` and `steps.jsonl` with
`buildJudgeMessage`, the function a run uses, and sends it through `judgeSession` and the
`@agon/llm` client: same system prompt, same output schema, temperature 0, and by default the
run's own judge model (`--model <provider/model>` names another).

- **informed**: the message with its last line, `SESSION ENDED: <outcome> (<reason>)`.
- **blind**: the same message without that line and the blank line before it.

Before any call the script checks that the informed message is the blind message plus the
trailer, character for character, and refuses to go on otherwise. Each row keeps the trailer and
the SHA-256 of both messages.

The informed arm is judged again instead of being read from the session row, for two reasons. A
verdict taken at another time is not a control for one taken now, even at temperature 0. And the
rebuilt message can differ from the one the run's judge read in its `FINAL PAGE` block: the record
keeps the page each step started from, so both arms read the page of the last recorded step, while
a run whose user declared itself done under an `event`, `url` or `text` criterion observed the page
once more and showed its judge that. Within a pair the trailer is the only difference. The report
prints how often the informed re-judgement and the stored judgement agree on `success`, as a check
on the reconstruction.

Blind means blind to the check's verdict, not to the session. The transcript in both arms still
ends with what the user did, including a `done:` or `give up:` action and its stated reason.

### Which sessions are judged twice

A session is judged when its scenario's criterion is anchored, it reached an outcome, it did not
fail, and `steps.jsonl` holds as many steps for it as its row counts. `--dry-run` prints the count
and how many were left out for each reason. Every eligible session is judged in both arms;
`--limit <n>` stops after the first n in file order, which is a prefix and not a random sample. A
row is appended only when both judgements returned, and sessions already in `judge-arms.jsonl` are
skipped, so a pass that stopped can be run again.

Each session costs two judge calls. `--max-usd` is required and is the client's hard stop on
spend; the provider key comes from the environment as for `agon run`. The usage of each call is
stored with its judgement in `judge-arms.jsonl`. It is not added to the session's `costUsd` or to
the run's totals, which stay as the run wrote them.

A `judge-arms.jsonl` row:

| field | what it holds |
|---|---|
| `sessionId`, `runId` | the session judged |
| `judgeModel`, `judgedAt` | the model both arms used, and when |
| `trailer` | the line the blind arm did not read |
| `finalPage` | where the `FINAL PAGE` block came from (`observation of the last recorded step`) |
| `informed`, `blind` | each `{ judgement, messageSha256 }`; `judgement` has the shape of a session's `judgement`, `usage` included |

### What the report adds

When a run directory holds `judge-arms.jsonl`, `judge-vs-outcome.mjs` prints a second table under
the first, and `--json` carries the same under `arms`. Runs without the file print as before.

- For each arm: the sessions rated high and how many of those the outcome check failed, then the
  share with its 95% Wilson interval, one line per arm. "Rated high" follows `--min-satisfaction`
  in both arms.
- **Verdict moved**: the sessions rated high in one arm and not in the other, split by which arm
  rated them high, each listed with its outcome and both summaries. This is the paired number, and
  the one that answers tacendaspace's question most directly: the two rates can sit close together
  while individual verdicts move in both directions.
- The same rules as the first table: a second judge whose model starts with `fake/` is listed and
  kept out of the total, an empty set prints `undefined (0 of 0)`, and under 30 rated-high
  sessions in either arm the output says `Small sample`.

On the example in [examples/blind-judge](../examples/blind-judge/README.md), a recorded offline
run whose second judge is scripted to repeat the outcome when told it:

```sh
node scripts/judge-vs-outcome.mjs examples/blind-judge
```

```
judge vs anchored outcome · 1 run(s) read, 0 counted · rated high = judge success

run                   date        judge model   sessions  anchored outcome  judged  rated high  of those, outcome failed  counted
run_wk6y4sjesld4zlf1  2026-12-24  fake/model-1  6         6                 6       3           0                         no (scripted judge)
total counted                                   0         0                 0       0           0

outcome check failed on rated-high work: undefined (0 of 0). No sample: no counted session carries a judgement beside an anchored outcome.

blind arm · 1 run(s) with judge-arms.jsonl, 0 counted · each session judged twice: informed read the SESSION ENDED trailer, blind did not

run                   judge model         judged twice  outcome failed  arm       rated high  of those, outcome failed  verdict moved  counted
run_wk6y4sjesld4zlf1  fake/peeking-judge  6             3               informed  3           0                         3 of 6         no (scripted judge)
                                                                        blind     6           3
total counted                             0             0               informed  0           0                         0 of 0
                                                                        blind     0           0

informed: outcome check failed on rated-high work: undefined (0 of 0)
blind:    outcome check failed on rated-high work: undefined (0 of 0)
verdict moved by the trailer: undefined (0 of 0). No sample: no counted session was judged in both arms.
```

The per-run rows show the layout: told the outcome, the scripted judge rated three sessions high
and the check failed none of them; not told, it rated all six high and the check failed three.
Those rows describe the script, not a judge, and the totals stay empty.

## What a count from this method will and will not show

- **The judge is not blind to the outcome.** The message the judge reads ends with
  `SESSION ENDED: <outcome> (<reason>)` whenever the session has an outcome by then
  (`buildJudgeMessage`). A judge that is told the check failed will rarely call the session a
  success, so a count taken this way is a floor on how often an uninformed judge would have been
  overruled. tacendaspace's test for a grader is "an outcome I didn't author": the anchored check
  passes it, and the judge, as wired today, has read the check's answer before giving its own.
  [The blind arm](#the-blind-arm) is the control for this, taken after the run; the judgement a
  run stores is still the informed one.
- **The blind arm measures the trailer and nothing else.** The transcript, the final page, the
  model and the prompt are held fixed, so a moved verdict is the effect of one line. It does not
  show which arm is right: on a session the check failed, a blind judge that says success may be
  misled by a transcript that looks finished, or may be seeing a goal the check does not cover.
  The listed sessions are there to be opened.
- **The cleanest cases are `check:` scenarios whose user declared itself done.** There the state
  check runs after the user stops, and its failure reads `state check failed after the agent
  declared done`. That is the case tacendaspace describes from their own forecasts, where "the
  outcome hit but the reason didn't hold", turned around: the transcript looks finished and the
  state says otherwise.
- **A simulated user is not a production agent.** The sessions are simulated users working toward
  a scenario goal. A disagreement rate over them describes this judge on these transcripts, and
  does not carry over to another judge, prompt or product.
- **One judge model per run.** The script reports the judge model of every run beside its counts
  and does not pool them into separate rates; with more than one judge model in the total, read
  the per-run rows.

tacendaspace declined to quote a share of their own that they had not counted, "because I haven't
been grading reason and outcome as separate columns long enough to quote one". The same holds
here: the columns exist on every session row, and no run with a model as judge has been counted.
