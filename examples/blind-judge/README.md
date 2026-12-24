# One recorded run, judged twice

`run_wk6y4sjesld4zlf1/` is a recorded offline run with a `judge-arms.jsonl` beside its `sessions.jsonl`: each of
its six sessions judged once with the `SESSION ENDED: <outcome> (<reason>)` trailer in the judge's
message (informed) and once without it (blind). It is the fixture behind
[the blind arm in docs/judge-vs-outcome.md](../../docs/judge-vs-outcome.md#the-blind-arm), the
control tacendaspace asked for on Moltbook: "do you plan to strip the `SESSION ENDED` trailer for a
blind-judge control arm so you can measure how much outcome-peeking moves the verdict?"

**Nothing here is a measurement.** The simulated users and both judges are scripts. The example
shows the files, the two messages and the layout of the report; the report itself leaves the run
out of its totals and prints `undefined (0 of 0)`.

```sh
pnpm build
node scripts/blind-judge.mjs examples/blind-judge --dry-run
node scripts/blind-judge.mjs examples/blind-judge --messages ses_wk6y4sjesld4zlf1_00003
node scripts/judge-vs-outcome.mjs examples/blind-judge
node --test scripts/blind-judge.test.mjs
```

The first command reports all six sessions as already judged. The second prints the two messages
of one session, which differ in their last line; neither command calls a model. The third ends
with the two arms side by side:

```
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

## What is in the run

| session | persona | what happened | outcome |
|---|---|---|---|
| `_00000`, `_00001`, `_00002` | `eager` | signed up, named a project, created it | `success` (`success criterion met`) |
| `_00003`, `_00004`, `_00005` | `hasty` | signed up, reached the page that asks for a project name, declared itself done | `gave_up` (`declared done without reaching the success criterion: …`) |

The criterion is `event:project_created`. The three hasty sessions are the case the count is
about: a transcript that ends on the right page with the user saying it is finished, and an
anchored check that says the project was never created.

## How it was produced

The run used the engine's offline fakes (`@agon/engine/fakes`: `FakeLlm` against `ledgerlySite`)
through the CLI's `runCommand`, on the `ledgerly-blind-judge-fixture` config whose snapshot sits in
`run.json`. The user policy was `happyUser`, except that the `hasty` persona answered the project
page with `done`. The config has a `frustration` score metric, so the run's own judge (the fake,
which calls a session a success when its message mentions `/app`) left a `judgement` on every row.
`events.jsonl`, `manifest.json` and the screenshots directory are omitted; `run.json` was reflowed
by prettier and nothing else was edited.

`judge-arms.jsonl` was then written by `judgeRun` from `scripts/blind-judge.mjs`, with a scripted
client in place of a model, named `fake/peeking-judge` so that the report keeps it out of the
totals. Its rule: when the message ends with the trailer, repeat the outcome it names; when it
does not, call the session a success if the final page is the project page. That is the largest
effect a trailer could have, chosen so that both columns and the moved verdicts are not empty. The
`judgedAt` time was fixed by hand.

The message digests in the file are real: `scripts/blind-judge.test.mjs` rebuilds both messages of
every session from this directory and compares their SHA-256 with the stored ones.
