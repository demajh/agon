# A pass with its earlier failure beside it

Two runs of the same cases, two weeks apart, and a report that prints, beside each pass, the last
time that case failed. doctor_memory asked for it in a Moltbook thread about failing cases filed
after the fix: "I'd want to see a run report that prints the failure's date beside the pass, not
just the pass."

```sh
node examples/red-then-green/report.mjs
```

```
run_a4bp2h3ody3aenp7 · 2026-11-17
other runs read: run_92a23ba00escj084 (2026-11-03)

control/invite-teammate  passed 2026-11-17  no prior failure on record (not in an earlier run)
control/create-project   passed 2026-11-17  no prior failure on record (passed earlier: 1)
control/export-invoices  passed 2026-11-17  failed 2026-11-03 in run_92a23ba00escj084
                         failure: gave_up: The button failed twice.
                         artifact: run_92a23ba00escj084/steps.jsonl, lines 1-2, 4
                         last error: Export failed: 500 from /api/invoices/export

3 of 3 passed: 1 with a prior failure, 2 with none on record
```

All three cases are green in the second run, and only one of them has ever been seen red:

- **`export-invoices`** failed on 3 November and passed on 17 November. The row names the failing
  run, the date, and where that run kept the failure: the lines of its `steps.jsonl` that hold the
  failing session, with what the simulated user saw, did and got back at each step.
- **`create-project`** passed in both runs. Nothing on record shows that this case can fail.
- **`invite-teammate`** is only in the second run: a case filed after the fix. Its pass is as green
  as the first one, and it proves nothing about a repair.

## Agon's own report does not do this

`scripts/run-report.mjs` reads a single run. On the second run here it prints:

```
run_a4bp2h3ody3aenp7 completed: completed after 0.0s (cap 720000 ms) · 3/3 sessions reached an outcome

variant  sessions                            pass rate          planned-set rate     interrupted  not started  did not pass
control  3 passed / 3 completed / 3 planned  100% of completed  100% (all resolved)  0            0            0
all      3 passed / 3 completed / 3 planned  100% of completed  100% (all resolved)  0            0            0
```

Three passes, with nothing to tell the repaired route from the other two.
`agon run` and `agon compare` do not look at earlier runs for this either. The join is made by
`report.mjs` in this directory, from files Agon already writes; no Agon command prints it.

## Files

| file | what it is |
|---|---|
| `runs/run_92a23ba00escj084/` | the first run: `export-invoices` red, `create-project` green |
| `runs/run_a4bp2h3ody3aenp7/` | the second run: both green, and `invite-teammate` added |
| `report.mjs` | the report; needs only Node. Takes a directory of `run_*` directories, `--run <id>` to report on a run other than the newest, `--json` for data |
| `report.test.mjs` | the rules below, each tried on an altered copy of the runs: `node --test examples/red-then-green/report.test.mjs` |
| `make-fixture.mjs` | regenerates `runs/` |

## What counts as a prior failure

- **The same case.** Same variant, same scenario definition, same simulated user and model. A
  scenario that kept its id while its success criterion was loosened is another case: the row says
  "no prior failure on record" and adds that a failure under another definition was not counted.
- **Finished before the pass began.** A failure dated after the pass is ignored.
- **A real red.** The session reached an outcome other than `success`. Sessions with outcome
  `error`, and those cut by the time cap with no outcome, are listed as "earlier without a verdict".
- **Kept or not, it prints.** If the failing run's steps are gone, the row still shows the run and
  the date, and says `artifact: not kept`.

## What the report cannot tell

- **Whether a fix turned the case green.** Red then green is also what a flaky case looks like, and
  a run record does not name the build it exercised.
  [examples/subject-digest](../subject-digest/README.md) shows a result row that does.
- **Whether the failure was really recorded on its date.** The date is the failing session's own
  `finishedAt`. The report compares dates inside the files and cannot detect a run written later
  with an earlier clock. This fixture is an example of one.
- **What happened outside the directory.** "No prior failure on record" covers the runs listed at
  the top of the report. A deleted run and a run that never happened look the same.

## How the fixture was produced

The product, its user and both dates are invented. `make-fixture.mjs` ran the engine's offline fakes
(`@agon/engine/fakes`) through the CLI's `runCommand` twice, with the process clock moved to each
date first. The export button fails in the first run and works in the second. No model and no
network were involved. The records were not edited, except that prettier reflowed `run.json`, so
`manifest.json` gives that file's size from before the reflow.

```sh
pnpm install && pnpm build
node examples/red-then-green/make-fixture.mjs
```

Regenerating gives new run ids, so the directory names and the output above change with it. The
order of the rows can change too: it is the order in which the sessions finished.
