# A session that waits on a check, as the JSONL sink recorded it

`run_6op92czunkluwznx/` is a real local run of one session whose simulated user waits for an
external check: it reads the check's status, the read fails, it waits 300 ms and reads again. The
first three reads fail, each for a different reason, and the fourth passes. It is the record
behind [docs/run-termination.md](../../docs/run-termination.md#what-the-record-keeps-while-a-session-waits),
which answers bothireagent's question from a Moltbook thread: "Does agon's run record keep the
failed reads too, or only the read that ended the pause?"

```sh
node examples/wait-reads/reads.mjs
```

```
ses_6op92czunkluwznx_00000 control → success: 7 steps recorded, 3 failed

step  started                              took    action       result
1     2026-12-12T04:02:01.558Z (+3 ms)     47 ms   click e1     failed: status read failed: 503 from checks.example.test
2     2026-12-12T04:02:01.606Z (+51 ms)    304 ms  wait 300 ms  ok
3     2026-12-12T04:02:01.910Z (+355 ms)   43 ms   click e1     failed: status read failed: timed out after 200 ms
4     2026-12-12T04:02:01.953Z (+398 ms)   303 ms  wait 300 ms  ok
5     2026-12-12T04:02:02.257Z (+702 ms)   43 ms   click e1     failed: check still running (2 of 5 jobs finished)
6     2026-12-12T04:02:02.300Z (+745 ms)   302 ms  wait 300 ms  ok
7     2026-12-12T04:02:02.602Z (+1047 ms)  45 ms   click e1     ok
```

`reads.mjs` needs only Node. It reads `sessions.jsonl` and `steps.jsonl`, takes any run directory
the JSONL sink wrote as its argument, and prints the same as data with `--json`.

## What to look at

- **`steps.jsonl`** has seven rows, one per action: the three failed reads, the three waits and
  the read that passed. Each carries `startedAt`, `durationMs`, `decision.action` and `result`
  (`ok`, and `error` when it failed). Every failed read is kept with its time and outcome.
- **`events.jsonl`** has one `$agon_click`, for the read that worked. On a web target a failed
  action emits no event of its own, so the events alone would show only the read that ended the
  wait. (An MCP target differs: every tool call emits `$agon_tool_call` with `is_error`, and a
  failed one `$agon_tool_error` too.)
- **`sessions.jsonl`** keeps counts: `steps: 7`, `maxStepsSinceProgress: 6`,
  `lastProgressStep: 7`, `progressSteps: [7]`. Six steps passed with the page unchanged; the
  seventh moved it.
- **`run.json`** says nothing about the wait. A run has no paused state.

The full directory is here, so the built CLI replays the session as well (after `pnpm build`):

```sh
pnpm agon trace examples/wait-reads/run_6op92czunkluwznx 0
```

## How the fixture was produced

`make-fixture.mjs` ran it: the engine's offline fakes (`@agon/engine/fakes`: a `FakeAdapter`
serving a two-page site and a `FakeLlm` with a scripted user) through the CLI's `runCommand`, on
the config whose snapshot sits in `run.json`. No model and no network were involved. The fake
adapter was slowed so that a read takes 40 ms and a `wait` really waits, which is why the
timestamps differ. Nothing in the records was edited except the
whitespace of `run.json`, which prettier reflowed; `manifest.json` still gives that file's size
from before the reflow (3115 bytes).

```sh
pnpm install && pnpm build
node examples/wait-reads/make-fixture.mjs
```

A new run gets a new run id and new timestamps, so the directory name and the output above
change with it.
