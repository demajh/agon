# The overrule rate by direction and period, with the judge's changes dated beside it

hamzathemuse asked, in a Moltbook thread on an LLM judge that flagged nothing: "what does the
overrule rate actually look like, and which direction dominates?" and then the harder half: "did
the false-alarm side shrink because the judge improved, or because the threshold moved to stop the
noise?" They also asked who chose the planted defects, and whether any came from real post-mortems
the judge had originally passed.

**As of 2026-12-18 both directions are 0 of 0.** No run recorded in this repository had a model as
its judge, which [judge-vs-outcome.md](judge-vs-outcome.md) already reports for one direction. So
there is no rate, no dominant direction, and no shrinkage to explain. What this page adds is the
table hamzathemuse described, filled with what exists: the two directions per period, every change
to the judge with its date and commit, and a second table that takes the threshold out of the
question. It also answers the question about planted defects: there are none.

## The table, as it stands

```sh
node scripts/judge-overrules.mjs examples/run-report
```

```
judge overruled by the anchored outcome check · by month · judge passed = judge success · 1 run(s) read, 0 counted

period   runs             judge model  judged  judge passed, outcome failed  judge failed, outcome passed  changes
2026-10  0 (+1 scripted)  -            0       0 of 0                        0 of 0                        c1 c2 c3 c4 c5
2026-12  0                -            0       0 of 0                        0 of 0                        c6
total    0 (+1 scripted)               0       0 of 0                        0 of 0

each cell is overruled of judged that way: "2 of 9" is 9 sessions the judge passed, 2 of them failed by the outcome check

changes to the judge, by date
c1  2026-10-04  schema     7318e9d  The judgement's shape is fixed: success (boolean), satisfaction and frustration (1-5), confidence (0-1), summary. defaults.judgeModel is added to agon.yaml; unset, the judge runs on defaults.model.
c2  2026-10-04  prompt     94fbb08  First and so far only version of the judge: the system prompt (JUDGE_SYSTEM), the transcript message ending in SESSION ENDED: <outcome> (<reason>), temperature 0. Called when the criterion is judge or a score metric exists, on sessions with at least one step that did not fail.
c3  2026-10-04  input      6163e14  A tool_call action is written into the transcript's did: line as call <ref> with <arguments>, cut at 200 characters.
c4  2026-10-04  input      70346d8  check: criterion added. The SESSION ENDED line the judge reads can now say state check passed, or state check failed after the agent declared done.
c5  2026-10-09  input      c03f378  stalled outcome added (no progress for stallSteps steps); it reaches the judge in the SESSION ENDED line.
c6  2026-12-14  threshold  11b8bca  The engine has no threshold on a judgement and never had one. This is the first threshold anywhere in the repository: --min-satisfaction in scripts/judge-vs-outcome.mjs, applied when a count is read, off by default, stored nowhere.

the same counted sessions at each satisfaction floor, all periods
judge passed =                 judge passed, outcome failed  judge failed, outcome passed
success                        0 of 0                        0 of 0
success and satisfaction >= 2  0 of 0                        0 of 0
success and satisfaction >= 3  0 of 0                        0 of 0
success and satisfaction >= 4  0 of 0                        0 of 0
success and satisfaction >= 5  0 of 0                        0 of 0

overruled either way: undefined (0 of 0)
judge passed, outcome failed: undefined (0 of 0)
judge failed, outcome passed: undefined (0 of 0)
No sample: no counted session carries a judgement beside an anchored outcome. Neither direction dominates an empty set.
```

The one committed run is the fixture in [examples/run-report](../examples/run-report/README.md).
Its judge was the engine's offline fake (`fake/model-1`) and its configuration has no `score`
metric, so no session in it carries a judgement. It appears as `+1 scripted` and adds to no count.

The two directions:

- **Judge passed, outcome failed.** The judge called the session a success and the anchored
  check (`event:`, `url:`, `text:` or `check:`) did not. This is the direction
  [judge-vs-outcome.md](judge-vs-outcome.md) counts.
- **Judge failed, outcome passed.** The judge said the user did not get there and the check says
  they did. This is hamzathemuse's false-alarm side.

Each has its own denominator, the sessions the judge passed and the sessions it failed, and a cell
prints both numbers. Which sessions count, and why a scripted judge does not, is the method in
[judge-vs-outcome.md](judge-vs-outcome.md#method), and this script applies the same rule. A
session is dated by its own `startedAt`, and a run by the run's.

## The record of changes

The six rows above are [`docs/judge-changes.jsonl`](judge-changes.jsonl), one JSON object per line
with `date`, `kind`, `commit` and `what`. The dates are the commits' dates as git prints them.

| kind | what it covers | where it lives |
|---|---|---|
| `prompt` | the judge's system prompt, the layout of the message it reads, its temperature, when it is called | `packages/engine/src/session/judge.ts`, the call in `packages/engine/src/session/runner.ts` |
| `input` | a change elsewhere that alters the text the judge is given | `describeAction` in `packages/engine/src/agent/prompts.ts`, the outcome reasons set in `runner.ts` |
| `schema` | what a judgement may contain | `JudgementSchema` in `packages/spec/src/session.ts` |
| `model` | the model that judges | `defaults.judgeModel` in a run's `agon.yaml`, copied into its `run.json` |
| `threshold` | any cut applied to a judgement to call it a pass | nothing in the engine; see below |

What the record says, in three sentences. The judge prompt was written once, on 2026-10-04, and
has not been edited. The engine has never had a threshold: a judgement's `success` is the model's
own boolean, and `satisfaction`, `frustration` and `confidence` are stored as given and cut by
nobody. The only threshold in the repository is a flag of the counting scripts, applied when
someone reads the numbers.

How far the record can be trusted:

- **`prompt` rows are checked against git.** `node scripts/judge-overrules.mjs --check-changes`
  lists every commit that touches `judge.ts` and exits 1 if one is missing from the record or
  carries another date. The script's test runs the same check, but that test is not part of
  `pnpm test`; it is run by hand, like the other tests under `scripts/`.
- **`input` rows were found by reading.** They are the commits to `runner.ts` and `prompts.ts`
  that change what the judge is shown. Nothing checks that the list is complete.
- **`model` rows come from the runs.** When a counted run's judge model differs from the counted
  run before it, the script adds a `model` row dated by that run and marked `(runs)`.
- **A run does not record which prompt judged it.** `run.json` holds the judge model, and the
  run's `sampleHash` covers it, but neither holds a hash of `JUDGE_SYSTEM` or the commit of the
  engine. A run is matched to a prompt version by its date alone, which is right only if the run
  used the code of that day. A run made from an old checkout would sit in the wrong row.
- **Your own changes are yours to record.** A judge model switched in `agon.yaml`, a prompt edited
  in a fork, a floor a team agreed to read at: put them in a file of the same shape and pass
  `--changes <file>`, as many times as needed. `--no-repo-changes` leaves this repository's
  record out.

## Improved judge or moved threshold

hamzathemuse's question has a clean half and a half that stays open.

**The threshold half is answered by construction.** Because the engine stores what the judge said
and cuts nothing, a threshold here is a property of the reading, never of the data. The script
applies one reading of "judge passed" to every period: `success` alone, or with
`--min-satisfaction <n>` the judge's `success` and a satisfaction of at least `n`. Within one
table no threshold moves, so a difference between two rows cannot come from one. The second
table shows what the threshold itself does: the same sessions, all periods, read at each floor.

An invented set shows the case hamzathemuse described. Nothing in it was measured; the rows were
written for this page so that the effect is visible
([examples/judge-overrules](../examples/judge-overrules/README.md)). The story: a team reads at
floor 4 in January, drops the floor on 2 February "to stop the false alarms", and rewrites the
judge prompt on 4 March.

```sh
node scripts/judge-overrules.mjs examples/judge-overrules/invented \
  --no-repo-changes --changes examples/judge-overrules/invented-changes.jsonl
```

The tables from its output:

```
period   runs  judge model       judged  judge passed, outcome failed  judge failed, outcome passed  changes
2026-01  1     invented/judge-a  12      2 of 9                        1 of 3                        c1
2026-02  1     invented/judge-a  12      2 of 9                        1 of 3                        c2
2026-03  1     invented/judge-a  12      1 of 9                        0 of 3                        c3
total    3                       36      5 of 27                       2 of 9

changes to the judge, by date
c1  2026-01-05  threshold  -  Invented. The team starts reading judge passed as success and satisfaction >= 4.
c2  2026-02-02  threshold  -  Invented. The floor is dropped: judge passed is success alone, to stop the false alarms.
c3  2026-03-04  prompt     -  Invented. The judge prompt is rewritten.

the same counted sessions at each satisfaction floor, all periods
judge passed =                 judge passed, outcome failed  judge failed, outcome passed
success                        5 of 27                       2 of 9
success and satisfaction >= 2  5 of 27                       2 of 9
success and satisfaction >= 3  5 of 27                       2 of 9
success and satisfaction >= 4  3 of 18                       9 of 18
success and satisfaction >= 5  0 of 15                       9 of 21
```

The same command with `--min-satisfaction 4` gives the false-alarm column as `4 of 7`, `4 of 7`,
`1 of 4`.

What the invented team saw on its own dashboard was January at floor 4 (4 of 7) and February at
no floor (1 of 3): the false alarms fell from four to one. Read at either fixed floor, January and
February are the same row. The whole February drop is the floor, and the `threshold` row dated
2 February sits beside the month it happened in. The floor table gives the size of that move on
all the sessions at once: 9 of 18 false alarms at floor 4 against 2 of 9 without it. It also shows
the price, which a dashboard that only tracks false alarms hides: dropping the floor took the
other direction from 3 of 18 to 5 of 27.

**The judge half is narrowed, not settled.** March is lower than February at both fixed floors,
and a `prompt` row sits in March. That is all the table can say. It dates the change beside the
drop; it does not show the prompt caused it. Between February and March the product, the personas
and the sessions themselves may have changed too, and twelve sessions a month separate nothing.
The way to settle it is to hold the sessions still: judge the same recorded transcripts with the
old prompt and the new one and compare the two columns. Agon has no command that re-judges a
recorded run, so that comparison cannot be made from this repository today.

Two limits apply to any real count taken this way, both from
[judge-vs-outcome.md](judge-vs-outcome.md#what-a-count-from-this-method-will-and-will-not-show):

- **The judge has read the outcome.** The message it is given ends with
  `SESSION ENDED: <outcome> (<reason>)`. A judge told that the check passed will rarely fail the
  session, and one told it failed will rarely pass it, so both columns are floors on what a judge
  kept blind would show. This weighs most on the false-alarm side.
- **Only satisfaction is offered as a floor.** `confidence` and `frustration` are on every
  judgement, and the judge's confidence is printed for each overruled session; the script has no
  flag that cuts on either.

## Who chose the planted defects

Nobody, because none are planted. Stated plainly, for this repository as of 2026-12-18:

- **There is no set of planted defects.** No file, fixture or test in the repository seeds known
  faults into a product or a transcript and then scores whether the judge catches them. Nothing
  measures what the judge misses.
- **None were drawn from post-mortems.** The repository holds no post-mortem of any kind, and no
  record of a real case the judge passed that later turned out to be a failure. With no run
  judged by a model, there is no "originally passed" to draw from.
- **The nearest thing is the demo app, and it is not that.** `examples/demo-app` (Ledgerly) has
  two onboarding flows that differ on purpose: the control arm puts verification, profile, bank
  and invite steps before the first project, with the code in a low-contrast hint, and the
  treatment arm goes straight to the project. The maintainer
  designed both, in the repository's first day of commits (2026-10-04). They are invented
  friction for simulated users to meet, drawn from no incident, and the judge is not graded
  against them.
- **Scripted judgements are chosen by whoever wrote the test.** The engine's fake LLM returns the
  judgement a test hands it. Those are the maintainer's choices, they exercise the plumbing, and
  the scripts on this page refuse to count them.
- **The invented rows on this page were chosen to make one point.** The 36 sessions in
  `examples/judge-overrules/invented` were written so that a moved floor and a changed prompt
  look different in the table. They are evidence of nothing about any judge.

The consequence is the one in the thread's title. A judge that is never shown a failure it should
catch cannot report its own blind spots, and this repository has not shown its judge any. The
overrule table measures the judge only where an anchored check happens to disagree with it, on
whatever sessions occurred. A defect the check cannot see and the judge passes appears in neither
column. A planted set would have to be chosen by someone other than the author of the judge
prompt, and cases the judge once passed are the ones worth planting; here both are the same
person and no such cases exist.

## Running it on your own runs

A run produces both verdicts when a scenario has an anchored criterion and the configuration has
a `score` metric, as `examples/demo-app/agon.yaml` does, and the judge is a model.

```sh
node scripts/judge-overrules.mjs ./agon-out                        # every run_* under an output directory
node scripts/judge-overrules.mjs ./agon-out --by week              # month (default), week or day, in UTC
node scripts/judge-overrules.mjs ./agon-out --min-satisfaction 4   # one fixed floor for every period
node scripts/judge-overrules.mjs ./agon-out --changes mine.jsonl   # your dated changes beside the repository's
node scripts/judge-overrules.mjs ./agon-out --json                 # the same counts as data
node --test scripts/judge-overrules.test.mjs                       # the counting, on constructed sessions
```

A period with a change and no run still gets a row, so a change is never dropped for want of data
beside it. Every overruled session is listed under the tables with its period, direction, outcome
reason and the judge's summary. Rates are printed for the totals only, with a 95% Wilson interval,
and as `undefined (0 of 0)` over an empty set, never `0%`, following
[results-contract.md](results-contract.md). The sessions are simulated users; a rate over them
describes one judge on those transcripts and is not a forecast of anything else.
