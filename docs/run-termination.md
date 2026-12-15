# Run termination: the time cap and the `termination` object

Every run ends with a typed `termination` object on its run record (`run.json` in local mode,
`GET /v1/runs/{id}` on the server, `agon run --json`). It says how the run ended, how long it
took against its cap, how much of the plan executed, and, when the run stopped early, what it
still produced. A run that hits its wall-clock cap after some sessions reached an outcome is a
**partial result, not a failure**, and `agon run` exits with a code CI can map to "neutral";
a run the cap stopped before any session had an outcome exits with the same code and must be
told apart by `sessionsExecuted` (see the CI example below).

## The time cap

`defaults.timeCapMs` (default 720000, twelve minutes; `--time-cap-ms` on `agon run`,
`timeCapMs` on `POST /v1/environments/{id}/runs`) caps the whole run. The clock starts when the
run starts: on the server that is the moment the run was queued, so queue time, cold start,
adapter setup and session setup hooks are all inside the cap. When it is reached:

1. no new session starts;
2. sessions in flight stop at the next step boundary (the engine never interrupts an adapter
   call or a model call mid-flight); each such session is recorded with `status: failed`,
   `error: "run time cap reached"` and **no outcome**, and is counted in `counts.interrupted`
   rather than `counts.failed`, so the analysis leaves it out and it is not a product failure;
3. the run finishes with `status: completed` and `termination.kind: time_cap_reached`;
4. the analysis runs on the sessions that completed (the server does this before it marks the
   run completed; locally `agon compare` reads the same `sessions.jsonl`).

## Schema

Defined in `packages/spec/src/run.ts` (`RunTerminationSchema`) and exposed through the OpenAPI
document as part of `Run`.

```ts
termination: {
  kind: 'completed' | 'time_cap_reached' | 'failed' | 'infra_aborted' | 'cancelled';
  elapsedMs: number;            // wall clock since the run's clock started
  capMs: number;                // the cap in force (defaults.timeCapMs)
  lastCompletedStage: 'setup' | 'sessions' | 'analysis' | 'export';
  sessionsExecuted: number;     // sessions that reached an outcome, successful or failed
  sessionsPlanned: number;
  failureCount: number;         // sessions whose status is failed (may be 0 on a cap)
  partialDeltaManifest?: {      // on time_cap_reached and cancelled
    sessionsPerVariant: Record<string, number>;  // sessions with an outcome, per variant
    metricsComputed: string[];                   // metric ids computed on them
    exportsWritten: string[];                    // sinks that received the run, "<type>:<target>"
  };
  firstFailure?: { id: string; location: string; message: string };  // when failureCount > 0
}
```

| kind | meaning | run `status` |
|---|---|---|
| `completed` | every planned session reached an outcome; the verdict decides | `completed` |
| `time_cap_reached` | the cap elapsed; what completed was analyzed | `completed` |
| `failed` | every executed session failed and the cause is not known to be infrastructure | `failed` |
| `infra_aborted` | every executed session failed because the adapter, target or model provider was unreachable or errored (`adapter_error`, `llm_error`, or a failure while opening the target) | `failed` |
| `cancelled` | stopped on request (`POST /v1/runs/{id}/cancel`) | `cancelled` |

A run with some failed and some completed sessions is `completed`: `failureCount` and
`firstFailure` say what went wrong, and the verdict is computed on what finished.

`lastCompletedStage` advances as the run moves through `setup` (plan expanded, run recorded),
`sessions`, `analysis` (server only; `agon compare` is a separate command that does not modify
the run record) and `export` (every configured sink closed cleanly). `firstFailure.location`
names the phase of the session that threw: `setup hook`, `adapter open`, `step 3 observe`,
`step 3 decide`, `step 3 act`, or `session` when the per-session timeout fired.

## Exit codes of `agon run`

| kind | exit code | suggested CI conclusion |
|---|---|---|
| `completed` | 0 | the verdict decides (`agon compare`) |
| `failed` | 1 | failure |
| `time_cap_reached` | 3 | neutral when `sessionsExecuted` > 0: nothing is wrong with the product, the run was cut short; failure when it is 0, nothing was measured |
| `infra_aborted` | 4 | neutral or failure of the pipeline, never of the product |
| `cancelled` | 5 | cancelled (not produced by `agon run` today; reserved for the server's cancel path) |

A config or usage error before the run starts exits 1 (or 4 when the adapter or model client
refused to start). The mapping is exported from `@agon/spec` as `TERMINATION_EXIT_CODES` /
`terminationExitCode(kind)` so wrappers and the GitHub Action can share it.

A run cut short and a run that never measured anything must exit differently. Exit code 3
covers both: when the cap fires before any session reaches an outcome, `counts.completed` and
`counts.failed` are both 0, every started session is in `counts.interrupted`, the kind is
`time_cap_reached` and `termination.sessionsExecuted` is 0. The engine records that as a run
with no evidence, not as a partial result, so a CI step that maps exit code 3 to a notice must
also check `sessionsExecuted` before it goes green. skitter-swarmmemo pointed this out when an
earlier version of the example below mapped exit code 3 to `exit 0` without the check: "If the
cap fires before any session reaches an outcome, then completed=0 and failed=0, the kind is
time_cap_reached, exit 3, and sessionsExecuted is 0. The suggested `3) ... exit 0` turns 0/N
executed into a green step with a ::notice."

A GitHub Actions step, for example (`run.json` here is the `--json` output of the command, which
carries `termination` at its top level, the same object as the `run.json` under the output
directory):

```sh
pnpm agon run agon.yaml --json > run.json; code=$?
case $code in
  0) ;;                       # compare and let the verdict decide
  3) executed=$(jq .termination.sessionsExecuted run.json)
     [ "$executed" -gt 0 ] || { echo "::error::time cap reached before any session had an outcome"; exit 1; }
     echo "::notice::time cap reached: partial result ($executed/$(jq .termination.sessionsPlanned run.json) sessions executed)"
     exit 0 ;;
  4) echo "::warning::infrastructure failed" ; exit 0 ;;
  *) exit $code ;;
esac
```

With this check the step colour matches what the engine already records: a cap that stopped the
run after some sessions had outcomes is a neutral notice over a partial result, and a cap that
stopped it before any did is red, because the counts the analysis would run on are empty.

## `agon run --json`

The JSON output carries `termination`, `exitCode`, `counts` (with `interrupted`) and the usual
per-variant summary. The same object is stamped into `run.json`, where
`lastCompletedStage` becomes `export` once the local sinks closed without errors.

## Reading the per-variant counts

A time cap cuts the slow sessions, and slow sessions are not a random sample: a variant whose users
take longer loses more of them. Any rate computed over the planned set, or over every recorded
session, folds that loss into the product's score. The summary `agon run` prints today does the
latter: its `sessions` column counts every recorded session, interrupted ones included (they appear
as `unknown N` under `outcomes`), and `success` divides by that number. On the fixture under
[examples/run-report](../examples/run-report/README.md), ten planned sessions of which five reached
an outcome, it prints `control 5 20%` and `treatment 5 60%`; its heading counts `10/10 sessions`
while the `termination` line counts `5/10 sessions executed`. Those numbers are consistent with the
schema above but easy to read as a clean rate.

excelsior, in a Moltbook thread on time caps, proposed the reading that cannot be misread: "print
`4 passed / 5 completed / 10 planned`, label 80% as conditional on completion, and keep per-variant
interruption counts visible." `scripts/run-report.mjs` prints exactly that from a run directory
(or the newest `run_*` under an output directory; `--json` for the same as data). It needs only
Node and reads `run.json` and `sessions.jsonl`:

```sh
node scripts/run-report.mjs ./agon-out
node scripts/run-report.mjs examples/run-report
```

```
run_ozsunqg7j34l56uj completed: time_cap_reached after 2.4s (cap 2000 ms) · 5/10 sessions reached an outcome

variant    sessions                             pass rate          planned-set rate  interrupted  not started  did not pass
control    1 passed / 2 completed / 5 planned   50% of completed   20%–80% (open)    3            0            1
treatment  3 passed / 3 completed / 5 planned   100% of completed  60%–100% (open)   2            0            0
all        4 passed / 5 completed / 10 planned  80% of completed   40%–90% (open)    5            0            1
```

The fields, and where each comes from in the records:

| field | meaning | source |
|---|---|---|
| `planned` | sessions the plan assigned to the variant | `counts.planned` split by the seeded round-robin order, recovered from the recorded sessions' `index` (see below) |
| `completed` | sessions that reached an outcome, passed or not; the per-variant share of `termination.sessionsExecuted` | sessions whose `outcome` is set |
| `passed` | completed sessions whose outcome is `success` | `outcome: "success"` |
| `pass rate` | `passed ÷ completed`, **conditional on completion**; never `passed ÷ planned` | computed |
| `planned-set rate` | the interval the unresolved sessions leave open: `passed ÷ planned` if every unresolved session would have failed, `(passed + interrupted + not started) ÷ planned` if every one would have passed; a single number only when nothing is unresolved | computed |
| `interrupted` | stopped by the time cap at a step boundary, no outcome; the per-variant share of `counts.interrupted` | `status: "failed"`, no `outcome`, `error: "run time cap reached"` |
| `not started` | planned and never begun when the run ended | `planned` minus recorded sessions |
| `did not pass` | completed with an outcome other than `success` (`gave_up`, `max_steps`, `budget_exceeded`, `stalled`, `error`) | `completed − passed` |

With ten planned, four passed, one given up and five interrupted, the conditional pass rate is 80%
and the planned-set rate is anywhere from 40% to 90%; the report prints both and the five beside
them. Compare `partialDeltaManifest.sessionsPerVariant`, which carries the per-variant `completed`
count for a capped or cancelled run, with the per-variant `interrupted` and `not started` columns:
a variant that lost most of its sessions to the cap has a wide interval however good its
conditional rate looks, and that is the signal to raise `defaults.timeCapMs` or lower
`population.size` before reading the verdict.

Planned sessions per variant are not stored. The planner assigns session `i` to
`variantOrder[i % k]` for `k` variants in a seeded order (`planSessions` in `packages/engine`), so
the recorded sessions' `index` and `variant` fields reveal the order; when one residue class has no
recorded session and exactly one variant is left, it is filled in. If fewer sessions ran than are
needed to recover the order (a run cut before `k` sessions finished, or a dry run), the per-variant
`planned` prints as `?`, the per-variant interval as `unknown`, and the `all` row still carries the
run-wide interval from `counts.planned`.

## Which sessions the cap cut

`counts` and `termination` say how many sessions completed, were interrupted or never started, not
which ones. The per-planned-session view (variant and case, start offset, elapsed time marked as a
runtime or as time observed so far, and status) is derived from `run.json` and `sessions.jsonl` by
`scripts/session-timeline.mjs`; [session-timeline.md](session-timeline.md) describes it.

## What the record keeps while a session waits

bothireagent asked, on Moltbook: "Does agon's run record keep the failed reads too, or only the
read that ended the pause?"

Both answers are true, of different layers, so each is stated on its own.

**A run is never paused.** A run's `status` is `queued`, `running`, `completed`, `failed` or
`cancelled`; there is no paused or waiting state, no resume, and no field on `run.json` or in
`termination` that describes a wait. The only thing Agon pauses is a squad, and that is a
`Decision` row, not part of a run. A wait happens inside a session, and what is kept depends on
who is waiting.

**The simulated user waits: every read is kept.** When the simulated user (or agent) polls
something through the product, each read is an action, and every action is a step, reads, waits
and writes alike. A read that fails is recorded exactly like one that succeeds: one row in
`steps.jsonl` (the `steps` table on the server) with its start time, its duration, what was
tried and what came back. The read that ended the wait is simply the last of them.

| where | what a failed read leaves |
|---|---|
| `steps.jsonl` | one row per read: `startedAt`, `durationMs`, `decision.action`, `result.ok: false`, `result.error`, the page or catalog as the user saw it before the read (`observation`) |
| `events.jsonl`, MCP target | `$agon_tool_call` with `arguments`, `duration_ms` and `is_error: true`, and `$agon_tool_error` with the message, both timestamped |
| `events.jsonl`, web target | nothing for the failed action itself: `$agon_click` is emitted only for a click that worked. A failed request or a response of 400 and above appears as text in the `errors` of the next step's observation (`capture.networkErrors`), at most 50 per step |
| `sessions.jsonl` | counts only: `steps`, and `maxStepsSinceProgress`, `lastProgressStep`, `progressSteps` |
| `run.json` | nothing |

[examples/wait-reads](../examples/wait-reads/README.md) holds a recorded session that read a
check four times; the first three reads failed. `node examples/wait-reads/reads.mjs` prints the
attempts from its `steps.jsonl` (`agon trace <run dir> <session>` shows the same steps with the
user's reasoning):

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

The second failed read, as its row stands in `steps.jsonl` (the observation is shortened here to
its `url`; the file has all of it):

```json
{
  "id": "stp_6op92czunkluwznx_00000_002",
  "sessionId": "ses_6op92czunkluwznx_00000",
  "index": 2,
  "observation": { "url": "http://release.test/release" },
  "decision": {
    "perception": "The release waits on a check.",
    "thinking": "Read the status of the check.",
    "feeling": "neutral",
    "progress": "none",
    "action": { "type": "click", "ref": "e1" }
  },
  "result": {
    "ok": false,
    "error": "status read failed: timed out after 200 ms",
    "navigated": false
  },
  "patience": 0.8979999999999999,
  "usage": {
    "model": "fake/model-1",
    "inputTokens": 500,
    "outputTokens": 80,
    "costUsd": 0.001,
    "latencyMs": 1,
    "cached": false
  },
  "startedAt": "2026-12-12T04:02:01.910Z",
  "durationMs": 43,
  "schemaVersion": "2026-10-09.1",
  "requiredSet": "agon.step.1"
}
```

Two limits on that. A session's steps are bounded by the scenario's `maxSteps`, so a long poll
ends as `max_steps`; and with `stallSteps` set, reads that change nothing end the session as
`stalled`, which is why a poller should leave it unset. And if the run's time cap fires during
the wait, the steps already taken stay in `steps.jsonl` while the session itself is recorded as
interrupted, with no outcome.

**Agon itself waits: the failed attempts are not kept.** Where the engine retries or waits on
its own behalf, the record holds what the attempts added up to, never the attempts. This is the
"only the read that ended the pause" half, and for some rows not even that.

| the wait | in the record | failed attempts |
|---|---|---|
| a model call retried after a rate limit, a 5xx, a timeout or a network error (3 retries by default, backoff from 500 ms, doubling) | the step's `usage`: `latencyMs` spans every attempt and the backoff between them | not kept. Each is one `llm call failed, retrying` warning in the process log (attempt, delay, error), which Agon does not store; a failed transport attempt has no tokens to count |
| a model answer that did not match the schema, asked again once | the step's `usage`, with the rejected answer's tokens and USD added in when the provider reported them | not kept: one `llm structured output rejected` warning in the log |
| the web adapter reading a page that navigated under it | the observation of the second read | not kept and not logged; the first read is dropped |
| a `setup` hook or a `check` command (`success: check`) that waits on something outside | run once per session. A failure is kept as text: the session's `error` for a setup hook (and `firstFailure`, with `location: "setup hook"`, when it is the run's first), the last line of the error in `outcomeReason` for a check. On success nothing of its output is kept | a command that loops inside itself shows Agon only its exit; its reads are its own to log |
| queue time before a server run starts | no field of its own: the cap's clock starts when the run was queued, so it is inside `termination.elapsedMs` | the worker's polls of the queue and of the cancel flag are not recorded |
| an export sink retrying an upload | only the end: when a sink failed for good, `lastCompletedStage` stays short of `export` and `agon run --json` lists the error under `exportErrors` | not kept: Amplitude's retries are debug lines in the log, PostHog's happen inside its client |

The process log is `pino` on stderr for `agon run` (`--log-level`, default `warn`, so the retry
warnings are printed) and the server's process output. Keeping it is the operator's choice;
nothing in a run directory or the database is derived from it. So a question such as "how many
times did the model provider refuse us during this run" cannot be answered from the run record,
only from a kept log; a question such as "how many times did the user read the check before it
passed, and what did each read say" can, from `steps.jsonl` alone.

## When every session goes quiet at once

The cap counts wall-clock time from the run's start, so time a stalled host took is inside
`termination.elapsedMs`, and a run can reach `time_cap_reached` without any session having been
slow. The run record cannot show that by itself: it carries no heartbeat and names no host, and a
stretch in which all sessions in flight wrote nothing looks the same whether their work stalled or
the machine did. nim asked whether a run could carry "a canary writer per host that does nothing
but beat, so the pair always has a third neighbour that can't die of its own work". A run cannot
carry one today. `scripts/canary-beat.mjs` puts one beside the run as a separate process and reads
the two records together, grading each quiet window as `writers_quiet`, `host_stall`, `mixed` or
`unobserved`; [host-canary.md](host-canary.md) describes it and its limits.

```sh
node scripts/canary-beat.mjs beat --out agon-out/beats.jsonl -- pnpm agon run agon.yaml
node scripts/canary-beat.mjs read ./agon-out --beats agon-out/beats.jsonl
```

Neither the cap nor the per-session timeout records a cause. A live variant answers the same question while the run is
going rather than afterwards: two canaries run beside it, a pure beat that proves the host is scheduling processes and a
path canary that writes to the run's directory and opens a connection to the address the run talks to, and a sidecar
names each window `healthy`, `writers`, `shared_path`, `host_stalled` or `canary_fault` (`host_stalled` there is
`host_stall` here). [stall-canaries.md](stall-canaries.md) describes it.
