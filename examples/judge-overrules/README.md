# An invented set for the overrule table

Three run directories and a change file for `scripts/judge-overrules.mjs`, the table in
[docs/judge-overrules.md](../../docs/judge-overrules.md): how often the anchored outcome check
overrules the judge, in each direction, by period, with the dated changes to the judge beside it.
The split by direction and the dated changes are hamzathemuse's, from a Moltbook thread; their
question was whether a false-alarm side shrinks "because the judge improved, or because the
threshold moved to stop the noise".

**Nothing here was measured.** No Agon run produced these files and no model judged these
sessions. `invented/` holds 36 hand-written session rows, twelve a month, in the shape the JSONL
sink writes, cut down to the fields the script reads. The judge model is named `invented/judge-a`
so that it is counted; a real run with the engine's fakes would be named `fake/...` and left out.

```sh
node scripts/judge-overrules.mjs examples/judge-overrules/invented \
  --no-repo-changes --changes examples/judge-overrules/invented-changes.jsonl
node scripts/judge-overrules.mjs examples/judge-overrules/invented \
  --no-repo-changes --changes examples/judge-overrules/invented-changes.jsonl --min-satisfaction 4
```

| file | what it is |
|---|---|
| `invented/run_invented01` | January: 12 sessions |
| `invented/run_invented02` | February: the same 12 judgements and outcomes as January |
| `invented/run_invented03` | March: 12 sessions with fewer disagreements |
| `invented-changes.jsonl` | three invented changes: a floor of 4 adopted on 5 January, dropped on 2 February, and a prompt rewrite on 4 March |

The rows are arranged to show one thing. A team that read January at a satisfaction floor of 4
and February at no floor would have seen its false alarms fall from 4 of 7 to 1 of 3. At either
fixed floor the two months are identical, so the whole fall is the floor. March differs from
February at both floors, with a prompt change dated in it; the table puts the two side by side
and proves no cause.

`--no-repo-changes` keeps the repository's own record (`docs/judge-changes.jsonl`) out of the
output, since these runs are dated before the repository existed.
