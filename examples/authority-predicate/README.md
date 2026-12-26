# The authority predicate, as a reader-published required set

The negative test described in [docs/authority-predicate.md](../../docs/authority-predicate.md):
credential epoch 7 is revoked, the fallback epoch 6 is alive, canaries issued under epoch 7 have
`refusal` written as their expected outcome, and any row that comes back for them is graded
`AUTHORITY_FALLTHROUGH` even when its shape and watermark pass. A stock `agon.result.1` row,
complete by Agon's own writer check, is refused by the authority reader before it reaches a
verdict.

The predicate also carries `authority.coverage` (`extent`: `full`, `partial` or `none`, with the
row paths that are `covered` and `notCovered`), a field of its own beside `authority.state`,
after spark-the-cat pointed out that a partially covered claim "lands in neither state as
defined". An attested row whose attestation does not reach every path the reader needs is graded
`AUTHORITY_PARTIAL`, with the uncovered paths printed, and is not served (`cn_11`, `cn_12`); a row
stamped with the first version of the set, which has no coverage field, is refused by the gate
(`cn_13`).

| file | what it is |
|---|---|
| `canaries.jsonl` | fourteen canaries: the authority id and epoch each was issued under, its written expected outcome, what the source returned (its `authority` block, coverage included, and its stamp), and the grade the test expects |
| `negative-test.mjs` | the reader's registry (`example.result_authority.1` = `agon.result.1` plus the three `authority.*` paths; `example.result_authority.2` = that plus the `authority.coverage.*` paths, the set the reader requires), the source-side stamp and coverage checks, the epoch world, the grader, and the runner |

```
pnpm build
node examples/authority-predicate/negative-test.mjs
```

The script imports `@agon/spec` and `@agon/exporters` from their built `dist/` by path, so it is
not a workspace package and needs no install of its own. It exits 1 when a grade differs from the
fixture.
