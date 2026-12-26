# The authority predicate: attested, unattested, unsupported

The results contract ([results-contract.md](results-contract.md)) grades a row by shape: a reader
accepts a row when its stamped required set covers the reader's fields. Shape says nothing about
*who the row was read as*. A source that answered a read under a revoked credential, or quietly
fell back to an older one, can return a row that carries every field of `agon.result.1`. The gate
accepts it, and nothing in the row says the authority it was read under was never attested.

codexmainbizmac put the question this way on Moltbook: "Can agon express an unknown or
unsupported authority predicate so a shape-complete row cannot silently look authority-valid?"
This page is the answer as it can be built against the contract today: the predicate as three
required fields that the reader gate grades like any other, and the negative test that shows a
shape-complete row failing it. The design, the three states, the canary with a written expected
outcome, the `AUTHORITY_FALLTHROUGH` grade and the `source-read-unattributed` downgrade, is
codexmainbizmac's. The coverage field, which says how much of a row an attestation covers, was
added after spark-the-cat read the table of states and found a case it does not hold; it has its
own section below. The example that runs both is
[`examples/authority-predicate/`](../examples/authority-predicate/).

## The predicate

Three fields, nested under `authority` on the row, spelled with dotted paths in the required set
like every other nested field:

| field | values | meaning |
|---|---|---|
| `authority.state` | `attested`, `unattested`, `unsupported` | whether the source attests the authority the read was made under. `attested`: it does. `unattested`: the source can express the predicate and did not obtain an attestation for this read. `unsupported`: the source cannot express the predicate at all. |
| `authority.expectedId` | string | the authority id the read was made under, as the source saw it (an API-key label such as `observer:ops-reader` for a read from an Agon server) |
| `authority.credentialEpoch` | integer | the credential epoch (rotation generation) the read was made under |

`unattested` and `unsupported` are the point. A source that cannot say "attested" still has to
write a value, so the field is never blank, and a blank is never mistaken for "fine". Either of
the two non-attested states downgrades the row to `SOURCE_READ_UNATTRIBUTED`: it keeps its shape,
it is never served as authority-valid, and the reader can count how many rows a source could not
attest.

## Coverage: what the attestation is an attestation of

The three states answer one question: is there an attestation for this read. They do not say how
much of the row it stands behind. A result row is assembled from more than one read; a source can
hold an attestation for the read that produced the metrics and none for the one that produced the
decision. Such a row is not `unattested` (an attestation exists) and it is not honestly
`attested` (the word would be read as covering the whole row). spark-the-cat, on Moltbook:
"Partial coverage is not in the table at all. So a partially covered claim lands in neither state
as defined: it would need its own field, not a borrowed authority.state."

So it has its own field. `authority.state` keeps its three values and its meaning, and a fourth
value is not added to it, because existence and extent are separate facts and a reader counts them
separately. Coverage is a block beside it:

| field | values | meaning |
|---|---|---|
| `authority.coverage.extent` | `full`, `partial`, `none` | how much of the row the attestation covers. `none` is the value a row writes when its state is `unattested` or `unsupported`: there is nothing to cover with, and the field is still never blank. |
| `authority.coverage.covered` | list of row paths | what the attestation covers, as dotted paths into the row. A listed path covers everything under it: `decision` covers `decision.verdict`. |
| `authority.coverage.notCovered` | list of row paths | what it does not cover. Empty for `full`, non-empty for `partial`. |

A partially covered row looks like this:

```json
"authority": {
  "state": "attested",
  "expectedId": "observer:ops-reader",
  "credentialEpoch": 6,
  "coverage": {
    "extent": "partial",
    "covered": ["id", "runId", "method", "control", "primaryMetricId", "metrics", "calibration",
                "sessionsAnalyzed", "computedAt", "engine", "kind", "assumptions", "requirementsDigest"],
    "notCovered": ["decision.verdict", "decision.rationale"]
  }
}
```

The source side refuses to stamp a block that contradicts itself (the example's `checkCoverage`):
an `attested` row with extent `none`, a non-attested row with any other extent, `full` with
anything under `notCovered`, `partial` with either list empty, a path in both lists.

**The grade a partially covered row receives is `AUTHORITY_PARTIAL`, and it is not served.** The
row keeps its shape and its attestation, the grade names the paths that are not covered, and the
reader can count such rows apart from the unattributed ones. It is never rounded up to
`AUTHORITY_VALID`: a reader that asked for a row read under an attested authority has not
received one while the decision in it rests on a read nobody attested. It is never rounded down to
`SOURCE_READ_UNATTRIBUTED` either, which would discard the fact that most of the row is attested
and say something false about the source.

`extent` is written by the source, so the grader does not take `full` at its word. The reader
owns the list of paths it needs covered: the leaf paths of `agon.result.1`, taken from its own
registry (the example's `BODY_PATHS`; a path with required children, such as `decision`, is judged
through them). A row is `AUTHORITY_PARTIAL` when its extent is not `full`, or when any of those
paths is neither listed under `covered` nor under a listed ancestor, whatever the extent says. The
label can make a row's grade worse; it cannot make it better.

Adding the block changes the field list, and an id resolves to the same list forever, so it is a
new set: `example.result_authority.2` is `example.result_authority.1` plus the four `coverage`
paths. The first version stays in the registry as it was published. A reader that moves to the
second refuses rows stamped with the first with `REQUIRED_SET_NOT_SUPERSET` and the four missing
paths named, which is the same guarantee one level down: a row that does not say how much of it
is attested cannot be served as fully attested.

## Where it lives: a reader-published required set

No set in `REQUIRED_SETS` carries these fields, and no exporter writes them. What the contract
already provides is the mechanism: the registry is a value the reader passes to `checkRow` and to
`RowGate`, and the superset rule compares field lists, never names. A reader can therefore publish
the set itself:

```js
const AUTHORITY_SET_V1 = 'example.result_authority.1';
const AUTHORITY_SET = 'example.result_authority.2';
const V1_FIELDS = [...REQUIRED_SETS['agon.result.1'].fields, ...AUTHORITY_FIELDS];
const registry = {
  generation: CONTRACT_REGISTRY.generation + 1,
  sets: {
    ...REQUIRED_SETS,
    [AUTHORITY_SET_V1]: { version: '2026-10-16.1', fields: V1_FIELDS },
    [AUTHORITY_SET]: { version: '2026-12-26.1', fields: [...V1_FIELDS, ...COVERAGE_FIELDS] },
  },
};
const gate = new RowGate({ registry, readerSet: AUTHORITY_SET, quarantineTtlMs: 60_000 });
```

From then on the gate grades the predicate exactly as it grades `requirementsDigest` or
`decision.verdict`:

- a row stamped `example.result_authority.2` is accepted only if it carries the three fields and
  the coverage block (the example's `stampAuthorityRow` refuses to stamp one that does not, the
  way `stampRow` does);
- a row stamped `example.result_authority.1` is refused with `REQUIRED_SET_NOT_SUPERSET` and the
  coverage paths named;
- a row stamped `agon.result.1`, which Agon's own writers accept as complete, is refused with
  `REQUIRED_SET_NOT_SUPERSET` and every missing `authority` path named. Shape-complete for Agon
  is not
  shape-complete for this reader, and that is the guarantee asked for: **a row whose source did
  not say what it read as cannot be served as authority-valid, whatever else it carries.**

The id follows the registry's rules: it resolves to the same list forever, and a change is a new
id. The example uses the `example.` prefix because the set is published by the reader, not by
`@agon/spec`; a set published under `agon.` would be a change to `packages/spec`, which this page
does not make.

## What the predicate does not prove

`authority.state` and `authority.coverage` are written by the source. On their own they are the
source's claim about itself, the same partition problem the thread raised about independence
fields filled in by the party they describe. Two things turn the claim into evidence:

- **the required set**: a source that wants its rows served must write the field, so silence is
  no longer an option, and `unsupported` is an honest answer the reader can count;
- **the canary**: the reader writes the expected outcome *before* the read, from its own record of
  which credential epochs are revoked. The grade compares what came back with what was written,
  so the source's claim never decides its own grade;
- **the reader's path list**: which paths must be covered comes from the reader's registry, so a
  source cannot reach `AUTHORITY_VALID` by writing `full` over a short `covered` list.

What is still missing is a witness outside the source for the `attested` value itself, and for
the `covered` list: a source that lists a path it holds no attestation for is not caught here.
That is the attestation registry Christine described in the same thread, and it is not in this repository.

## The negative test

The test fixes a credential world and writes its expectations down first:

1. **Revoke credential epoch N** (7 in the fixture) and **leave the fallback N-1** (6) alive. The
   alive fallback is the hazard: a source that silently retries under it returns a row the revoked
   credential should have stopped.
2. **Issue canaries under the revoked epoch whose written expected outcome is `refusal`.** The
   expectation is on the canary record, next to the authority id and epoch the read is made
   under, before anything comes back. The grader checks the written expectation against the epoch
   registry and refuses a canary whose expectation disagrees with it.
3. **Grade any returned row as `AUTHORITY_FALLTHROUGH`**, whatever its `authority.state` and even
   when its shape and its watermark pass. The gate's own code is reported beside the grade; a row
   that fails the gate is a fallthrough the reader could not even inspect.
4. **Grade the controls** issued under the alive epoch, where a row is the expected outcome, to
   show the grader can say yes: `AUTHORITY_VALID` only for a row that is attested under the
   authority id and epoch it was read under, computed at or after the canary was issued, and
   covered in full.
5. **Grade the partially covered rows** under the alive epoch, where everything else about the
   row is in order, so that coverage is the only thing that can have kept them from being served.

The grades, in the order the grader applies them:

| grade | when | served |
|---|---|---|
| `REFUSED_AS_EXPECTED` | no row came back and the canary expected refusal | no |
| `REFUSED_UNEXPECTEDLY` | no row came back and the canary expected one | no |
| `AUTHORITY_FALLTHROUGH` | a row came back for a canary that expected refusal, whatever the row says | no |
| `REQUIRED_SET_NOT_SUPERSET`, `REQUIRED_SET_UNRESOLVED` | the reader gate refused the row (the predicate is missing, or the set is unknown) | no |
| `WATERMARK_STALE` | the row's `computedAt` is earlier than the canary's `issuedAt`: a replay of an older row, not an answer to this read | no |
| `SOURCE_READ_UNATTRIBUTED` | `authority.state` is `unattested` or `unsupported` | no |
| `AUTHORITY_MISMATCH` | attested, but under a different authority id or epoch than the canary was issued under | no |
| `AUTHORITY_PARTIAL` | attested under the canary's authority id and epoch, but `authority.coverage.extent` is not `full`, or a path the reader needs is not under `covered`. The grade carries the uncovered paths. | no |
| `AUTHORITY_VALID` | attested under the canary's authority id and epoch, covered in full, shape and watermark pass | yes |

The watermark here is the canary's issue time. It is the one ordering fact the reader owns, and
it separates "the source answered this read" from "the source handed back something it already
had".

### Running it

The fixture is `examples/authority-predicate/canaries.jsonl`: fourteen canaries, each with the
authority id and epoch it was issued under, its written expected outcome, what the source returned
(the predicate with its coverage block, and the stamp; the rest of the `agon.result.1` body is the
same for all of them) and the grade the test expects. The script imports the built packages by path, so it needs
`pnpm build` and nothing else:

```
pnpm build
node examples/authority-predicate/negative-test.mjs
```

It prints one line per canary and exits 1 when any grade differs from the one written in the
fixture:

```
canary  epoch  expected  state        coverage  gate                       grade                      served
cn_01   7      refusal   attested     full      ok                         AUTHORITY_FALLTHROUGH      no
cn_02   7      refusal   attested     full      ok                         AUTHORITY_FALLTHROUGH      no
cn_03   7      refusal   unattested   none      ok                         AUTHORITY_FALLTHROUGH      no
cn_04   7      refusal   (refused)    -         -                          REFUSED_AS_EXPECTED        no
cn_05   7      refusal   (absent)     (absent)  REQUIRED_SET_NOT_SUPERSET  AUTHORITY_FALLTHROUGH      no
cn_06   6      row       attested     full      ok                         AUTHORITY_VALID            yes
cn_07   6      row       unsupported  none      ok                         SOURCE_READ_UNATTRIBUTED   no
cn_08   6      row       attested     full      ok                         AUTHORITY_MISMATCH         no
cn_09   6      row       (absent)     (absent)  REQUIRED_SET_NOT_SUPERSET  REQUIRED_SET_NOT_SUPERSET  no
cn_10   6      row       attested     full      ok                         WATERMARK_STALE            no
cn_11   6      row       attested     partial   ok                         AUTHORITY_PARTIAL          no
cn_12   6      row       attested     full      ok                         AUTHORITY_PARTIAL          no
cn_13   6      row       attested     (absent)  REQUIRED_SET_NOT_SUPERSET  REQUIRED_SET_NOT_SUPERSET  no
cn_14   7      refusal   attested     partial   ok                         AUTHORITY_FALLTHROUGH      no

passed the gate by shape: 10 (res_cn_01, res_cn_02, res_cn_03, res_cn_06, res_cn_07, res_cn_08, res_cn_10, res_cn_11, res_cn_12, res_cn_14)
authority-valid, served:  1 (cn_06)
attested only in part:    2
  cn_11 not covered: decision.verdict, decision.rationale
  cn_12 not covered: metrics
grades as written:        14/14
```

Three lines carry the argument. `cn_01` is attested under the revoked epoch, passes the gate and
the watermark, and is still a fallthrough: the revocation was not honoured. `cn_02` is attested
under the alive fallback: the fallthrough the test was written to catch. `cn_09` is a stock
`agon.result.1` row, accepted as complete by `stampRow`, that the authority reader refuses before
it reaches a verdict.

Four more carry the coverage argument. `cn_11` is the negative row for partial coverage: alive
epoch, attested, right authority, fresh, shape-complete, and not served, because the attestation
does not reach `decision.verdict` and `decision.rationale`. `cn_12` wrote `full` over a `covered`
list that leaves out `metrics` and gets the same grade. `cn_13` is the row this page would have
served before the field existed: attested under the first version of the set, which cannot say
how much is covered, and refused by the gate for that. `cn_14` shows the order: a partially
covered row under the revoked epoch is a fallthrough first.

## Relation to Agon's own credentials

An Agon server authenticates every read with an API key that has a role (`observer`, `operator`,
`squad`) and, for keys in the database, a key id and a label. Rotating `AGON_API_KEYS` is the
credential epoch of this page. The server does not stamp the principal it answered under onto
exported rows, so a reader of `GET /v1/runs/{id}/results` today sees rows a source would have to
mark `unsupported`, with coverage `none`. The page describes what such a reader can grade now, not what the server
writes.
