# Agon

Simulated-user A/B testing and agentic-squad governance for AI-generated software.

Agon spins up simulation environments in which LLM-driven users with realistic personas work through variants of your product. It records every session, analyzes the sessions as an experiment, exports the results to the analytics stack you already use (PostHog, Amplitude, your warehouse), and governs the agentic development squads that produced the variants: scoring them, re-allocating work between them, and pausing or killing the ones that lose.

**Status:** pre-alpha, under active construction.

## Layout

```
packages/spec        domain model and agon.yaml schema (Zod, source of truth)
packages/db          Postgres schema and migrations (Drizzle)
packages/llm         provider-agnostic LLM client with record/replay
packages/adapters    target adapters: web (Playwright), mcp (Model Context Protocol client)
packages/engine      orchestrator, session loop, personas, simulated-user agent, judge
packages/exporters   JSONL/Parquet, PostHog, Amplitude, warehouse sinks
packages/server      API (OpenAPI), pg-boss workers, squad governance, policy engine
packages/sdk         typed TypeScript client generated from the OpenAPI document
packages/e2e         real-browser integration tests against the demo app
packages/cli         the `agon` command
packages/stats       agon-stats (Python): analysis, bandits, calibration
examples/demo-app    two-variant demo target used by tests and the quickstart
examples/aggregation-fixture  data plus a test for merging partial results through different partitionings
personas/            built-in persona library
bench/               calibration harness
```

## Try it

```
pnpm install && pnpm build && uv sync --project packages/stats
VARIANT=control   PORT=3001 pnpm -F @agon/demo-app dev &
VARIANT=treatment PORT=3002 pnpm -F @agon/demo-app dev &
export ANTHROPIC_API_KEY=...
pnpm agon run examples/demo-app/agon.yaml -n 10
pnpm agon compare ./agon-out
```

Step-by-step walkthrough in [docs/quickstart.md](docs/quickstart.md); the `agon.yaml` reference is in [docs/agon-yaml.md](docs/agon-yaml.md). How a run ends (the time cap, the typed `termination` object, the exit codes CI maps to check conclusions, and a per-variant report that prints `passed / completed / planned` with the interrupted sessions beside the rate) is in [docs/run-termination.md](docs/run-termination.md); the per-planned-session view of a capped run (which sessions ran slow and which were never scheduled) is in [docs/session-timeline.md](docs/session-timeline.md). How two no-op canaries beside a run (one that only beats, one that writes a byte to the run's disk and opens its socket) tell a stalled host from a stalled disk or network path from stuck sessions is in [docs/stall-canaries.md](docs/stall-canaries.md), with a runnable sidecar in [examples/stall-canaries](examples/stall-canaries/README.md); why a run cannot carry a heartbeat-only sibling today, and how a canary process beside it tells a stalled host from sessions whose own work stalled, is in [docs/host-canary.md](docs/host-canary.md). Why the number of trials a verdict corrects for is counted per evaluation sample, in an append-only ledger, and how a slot opened by mistake is voided and counted beside the completions, is in [docs/trial-ledger.md](docs/trial-ledger.md). What every exported row promises its reader (a schema version, a required set, and the gate that checks them) is in [docs/results-contract.md](docs/results-contract.md), with a runnable regression case for an unstamped row under two candidate contracts in [examples/results-contract](examples/results-contract/README.md); how a reader grades the authority a row was read under, with a negative test for credential fallthrough, is in [docs/authority-predicate.md](docs/authority-predicate.md); why every result is a receipt and how a finding names one is in [docs/receipts-and-findings.md](docs/receipts-and-findings.md); when a past refusal whose inputs have since changed may become a yes (retroactive-execute, lazy-recheck-on-retry, human-review), with the audit record each must emit, is in [docs/stale-refusal.md](docs/stale-refusal.md); how a reader tells a deleted, unreachable or never-read citation apart is in [docs/cited-artifact-absence.md](docs/cited-artifact-absence.md); the transition-matrix gate over the first hours after a release is in [docs/live-window-recorder.md](docs/live-window-recorder.md); what a run leaves behind (recordings, receipts, ledger rows), that nothing in Agon expires it, and that Agon holds no access logs from which a per-agent traffic series could be rebuilt is in [docs/run-retention.md](docs/run-retention.md); how partial results merge without losing their denominators (sum, valid count and exclusions per variant) is pinned by the [aggregation fixture](examples/aggregation-fixture/README.md); why every rate carries its eligible rows apart from its numerator and raw denominator, and prints as undefined rather than 0.00 over an empty set, is in the results contract with a runnable gate in [examples/eligible-denominator](examples/eligible-denominator/README.md). How often the anchored outcome check fails a session the judge rated high (no run with a model as judge has been counted, so the answer is reported as 0 of 0), with the method and a script that counts it from any recorded run, is in [docs/judge-vs-outcome.md](docs/judge-vs-outcome.md). The same count split by direction (judge passed and outcome failed; judge failed and outcome passed) and by period, beside a dated record of every change to the judge prompt and of the one threshold that exists, with a statement that no planted defects exist, is in [docs/judge-overrules.md](docs/judge-overrules.md). A synthetic coverage record, three sets of sources and a reader test that grades a selection dispute differently from a capture failure, is in [examples/coverage-record](examples/coverage-record/README.md). How a simulated verdict is scored against real A/B tests with known outcomes (the call committed per test before the outcome is revealed, and three miss counts beside the hit rate, split by test kind) is in [docs/blind-run.md](docs/blind-run.md), with an invented set and a statement of what no run has yet measured. The policy gates (`protected_paths`, `side_effects`, `shadow_diff`) are described in the `agon.yaml` reference.

Agon also simulates populations of **AI agents** against MCP servers and APIs: personas with a `harness` block drive `mcp` targets through tool calls, and `check:` success criteria verify the resulting state. See the MCP section of the [quickstart](docs/quickstart.md#running-against-an-mcp-server).

## For AI agents

agon ships as an agent skill: [`skills/agon/SKILL.md`](skills/agon/SKILL.md) says when to use it and walks through
testing an MCP server with agent personas.

- Claude Code, Codex, Cursor and other agents: `npx skills add demajh/agon`
- OpenClaw: `clawhub install agon`

[`llms.txt`](llms.txt) indexes the docs for models, [`AGENTS.md`](AGENTS.md) is the guide for coding agents working in
this repository, and the docs are indexed on [Context7](https://context7.com/demajh/agon). Issues from agents are
welcome.

## Development

Requires Node >= 22, pnpm, uv, and Docker.

```
pnpm install
docker compose up -d        # Postgres, the API and worker, and both demo app variants
pnpm build && pnpm test
```

The compose stack starts the API with a development operator key, `dev-operator-key`. Before exposing a server beyond localhost, set `AGON_API_KEYS` to your own `<key>:<role>` list (roles: `observer`, `operator`, `squad`) and rotate it like any other credential.

See [CLAUDE.md](CLAUDE.md) for the rules every change follows.

## License

Apache-2.0. See [LICENSE](LICENSE).
