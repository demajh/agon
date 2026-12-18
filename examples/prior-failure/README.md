# "No prior failure found" and "no record kept", printed apart

A row that is green today invites the question of when it last failed. Two different situations
leave that question without a date, and a report that prints the same blank for both says more
than it knows. hamzathemuse asked for the split on Moltbook:

> what proportion of routes can't be reconstructed at all? ... will an unreconstructable route
> print differently from a never-failed one? "No prior failure found" and "no record kept" are
> different claims

In Agon the nearest thing to a route is a **row**: one variant on one scenario. This directory
holds a small run history in which every answer occurs, and `scripts/prior-failure.mjs` prints
them apart and counts them:

```sh
node scripts/prior-failure.mjs examples/prior-failure/runs
```

```
run_u4r88voa15ixdea1 (prior-failure-fixture) started 2026-12-18T00:32:49Z · sample d5e2421a148e · simulated sessions
earlier runs of this sample: 5 known · 3 with sessions kept · 2 with no record

variant     scenario       today       last earlier failure
control     sign-up        5/5 passed  2026-12-18T00:32:47Z run_y6ls8562o9majj6g: 6 of 6 sessions did not pass (max_steps 4, gave_up 2) · 1 run since, all kept, none failed
control     first-project  1/1 passed  not established: no failure in 3 runs searched; 2 runs left no record
short-form  sign-up        3/3 passed  no record kept: 2 runs on the ledger, sessions of none kept
short-form  first-project  3/3 passed  no record kept: 2 runs on the ledger, sessions of none kept
guided      sign-up        3/3 passed  2026-12-18T00:32:46Z run_jyylysuzp6gzjk2k: 5 of 5 sessions did not pass (gave_up 2, max_steps 3) · 2 runs since, all kept, none failed
guided      first-project  3/3 passed  no prior failure found: 3 of 3 runs searched

6 of 6 rows are green today. Of those 6:
  3 answered (50%): 2 last failure found, 1 no prior failure found
  1 not established: part of the history was searched, part left no record
  2 no record kept (33%): cannot be reconstructed at all
```

(The output ends with a six-line legend, left out here.) `--json` prints the same as data,
`--run <run id>` takes another run as "today", and `--ledger-dir <dir>` reads the ledger from
somewhere other than `<parent of the output directory>/.agon/ledger`.

## Why the two claims can be told apart at all

Agon keeps two things that outlive a run, in different places
([docs/run-retention.md](../../docs/run-retention.md)):

- the **run directory** (`<out>/<runId>/`), whose `sessions.jsonl` holds every session's outcome;
- the **evaluation ledger** (`<parent of out>/.agon/ledger/<sampleHash>.jsonl`,
  [docs/trial-ledger.md](../../docs/trial-ledger.md)), which gets one `started` row per run and
  variant before any session runs, and holds no outcomes: its `completed` rows say
  `9 sessions, completed`, not how many passed.

Nothing deletes either on a schedule, but they are deleted separately: clearing an output
directory leaves the ledger beside it. So the ledger can name a run whose sessions are gone. That
is the whole distinction:

| printed | what was checked | what it claims |
|---|---|---|
| a date and a run id | a kept run holds a failure of the row, and every later run of the variant on the ledger is kept and clean | this was the last earlier failure |
| `no prior failure found: 3 of 3 runs searched` | every earlier run of the variant on the ledger still has its sessions; none holds a failure of the row | a search with a stated reach came back empty |
| `no record kept` | the ledger lists earlier runs of the variant, or there is no ledger to list them; no sessions of any earlier run are kept | nothing. The row may have failed in any of them |
| `not established` | some earlier runs were searched, others left no record | only what the detail says: the failure found may not be the last, or the clean runs searched are not all the runs |

The fixture shows why the third line must not borrow the second one's wording. The two removed
runs are `run_scp4v1by24f0pcec` and `run_h8sdylemt9394twm`; the ledger file here still names both.
In the first of them `short-form` on `sign-up` was served a form whose submit button fails
(`make-fixture.mjs`, first entry of `RUNS`), so that row did fail before today. Nothing kept can
show it. A report that printed "no prior failure found" for it would be wrong, and "no record
kept" is right.

Other rules the script applies, each chosen so that a line never claims more than was read:

- A row is green today when it has at least one session and every one ended with outcome
  `success`. Rows that are not green are listed and left out of the proportion.
- A failure is a session with an outcome other than `success` (`gave_up`, `max_steps`,
  `budget_exceeded`, `stalled`, `error`). A session with no outcome, such as one the time cap
  interrupted, is neither a pass nor a failure; "no prior failure found" reports how many of those
  the searched runs held.
- Only runs of the same sample (`run.sampleHash`) are searched, because that is what the ledger is
  keyed by and what makes two runs' rows the same question. Run directories of another sample are
  counted in the header and not searched.
- "Every earlier run" means every run on the ledger. Without a ledger file, or with one that does
  not list a run directory that is still there, the script has no list of the runs that existed
  and never prints "no prior failure found" or an unqualified last failure.
- Rows are matched by variant name. A redeploy under the same name with other code has another
  `variantKey` on the ledger and is still searched as the same row.
- The search reaches back to the oldest ledger row of the sample and says nothing about what came
  before it.

## The count over the run directories this repository holds

Besides this fixture the repository holds three recorded run directories, each a single run of
its own sample, committed without a ledger. The same command on each:

| output directory | rows | green today | answered | not established | no record kept |
|---|---|---|---|---|---|
| `examples/host-canary` | 2 | 2 | 0 | 0 | 2 |
| `examples/wait-reads` | 1 | 1 | 0 | 0 | 1 |
| `examples/run-report` | 2 | 0 | | | |
| together | 5 | 3 | 0 | 0 | 3 |

So of the 3 rows that are green in the run history the repository itself holds, the last earlier
failure can be reconstructed for 0, and 3 of 3 (100%) cannot be reconstructed at all: each run
directory is the only one of its sample here and no ledger came with it, so the script cannot even
say whether an earlier run existed. In this fixture the figure is 2 of 6 (33%), with 1 more
answered only in part. Neither number is a property of Agon. Agon has no retention policy, so the
proportion in any output directory is decided by what its operator kept, and the command above is
how to read it there.

## How the fixture was produced

`make-fixture.mjs` ran six runs of one config through the CLI's `runCommand` with the engine's
offline fakes (`@agon/engine/fakes`: `FakeLlm(happyUser)` against `ledgerlySite`), 18 sessions
each, about a second apart; no model was called. The variants differ per run (`control` with
`short-form` twice, `control` with `guided` three times, then all three), which leaves the sample
hash unchanged. In three of the runs one row got a "Create account" button that fails on every
click, so its sessions ended in `gave_up` or `max_steps`. The script then copied `run.json` and
`sessions.jsonl` of the four newest runs and the whole ledger into this directory, and left the two
oldest run directories behind. Nothing in the records was edited except the whitespace of
`run.json`, which prettier reflowed.

`steps.jsonl`, `events.jsonl` and `manifest.json` are omitted; the report reads only `run.json`,
`sessions.jsonl` and the ledger file. `agon trace` and `agon compare` need the full directory and
are not meant to run on these. Running `make-fixture.mjs` again (after `pnpm install && pnpm
build`) writes new run ids and timestamps, so the sample output above and the test's expectations
about this directory hold for the committed records.

`node --test scripts/prior-failure.test.mjs` checks each answer on histories written for the
test, and the six rows above on the records here.
