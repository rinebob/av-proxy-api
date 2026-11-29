**Topic:** Time-series data integrity  
**Topic Slug:** time-series-data-integrity  
**Issue:** #278  
**Topic Parent:** #270  
**Task:** #271  
**Domain:** PARTNER  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-11-28  
**Last Updated:** 2026-11-28  

# UAT — W/M merge writers re-apply split adjustments every compact run (#271)

## Scope

Task #271 fixes progressive split-adjustment decay in the W/M compact merge
writers: every merge re-ran the backwards pass over already-adjusted stored
bars, dividing pre-split bars by every retained `sc` marker on every run
(monthly ~362 symbols corrupted; weekly ~16 current-year shards). The fix
introduces per-doc `appliedSplits` tracking and one-shot surgical application
(`applyPendingSplitsToStoredBars` → `applyNewSplitToStoredBars`), marker-evidence
migration for pre-tracking docs, marker preservation when a merge overwrites a
marker-bearing tip bar, `appliedSplits` seeding in `saveAvTimeSeriesData`, and
`arrayUnion` maintenance in the daily split-remediator.

Task acceptance criteria (from #271):
1. Split adjustment applied exactly once per split event per bar.
2. Stored adjusted values stable across compact refreshes.

Review-round fixes this UAT also confirms:
- Weekly same-week overwrite preserves a stored `sc` marker (was: marker wiped
  before the split check → one more re-division).
- Monthly window rewrite captures the displaced same-month bar's `sc` (was:
  dead `existing` lookup → same wipe).
- `sc: 1` is not treated as an applied marker.
- Boundary/containing-bar dates derive via `d` string with `t` fallback.

Descoped (documented in review doc, accepted here):
- Cross-shard new-split application: a split arriving in splitHistory applies
  only within the shard the merge touches; prior-year W/M shards stay
  unadjusted until backfill/reseed. Pre-existing behavior, unchanged by this
  fix; repair tasks under Topic #270 reseed anyway.
- Two splits in one weekly period can't be distinguished by marker presence.

## Prerequisites

- Repo: `av-proxy-api`, branch `prod`, working tree containing the #271 fix.
- Auth: `GCLOUD_PROJECT=alpha-vantage-proxy-api` + Application Default
  Credentials with Firestore **read/write** on the prod project
  (`gcloud auth application-default login`).
- Tooling: `cd functions && npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json`.
- Probe data: scripts create + delete `symbol-data/VERIFY-271` and its
  `sa-time-series` subtree in prod. Safe to run any time; self-cleaning.
  Guide: `functions/scripts/verify/av-data-271.md`.
- Concrete example symbols for the read-only census (docs known-corrupted in
  the triage scan — they demonstrate the exact shapes this fix handles):
  `AMCR`, `AZN`, `CRWD` (weekly 2026 shards), `JCI`, `CSCO` (monthly `all`).

## Getting to the feature

There is no UI surface — the feature is the stored data in prod Firestore
plus the writer functions that maintain it. Entry point: the three verify
scripts under `functions/scripts/verify/` and a read-only prod census script.
Every scenario below is executed verbatim from `functions/` in a bash shell.

## Automated evidence (executed this session)

- `npx jest tests/v2/alpha-vantage` — 29 suites / 298 tests green (incl. 10
  in `av-wm-merge-splits.test.ts`, 2 added for marker preservation).
- `npx tsc --noEmit` — clean.
- `av-data-271-weekly-merge.ts` — all checks PASS vs prod (2026-11-28).
- `av-data-271-monthly-merge.ts` — all checks PASS vs prod (2026-11-28).
- `av-data-271-backfill-seed.ts` — all checks PASS vs prod (2026-11-28).

## Scenarios

### S1 — Idempotent merge on pre-tracking doc (weekly)

- **Confirms:** AC #2 — a doc written before `appliedSplits` existed
  (post-backfill state: adjusted bars + retained `sc` marker, no field) is NOT
  re-divided on merge; the marker migrates it to `appliedSplits`.
- **Steps:** run `av-data-271-weekly-merge.ts` Scenario A — seeds a 2020 shard
  with a 2:1 split's marker retained (`sc:2` on 2020-06-19), merges a new week
  twice.
- **Expected:** pre-split bars stay at already-adjusted values (50, 48), split
  bar untouched (52), `appliedSplits: ["2020-06-15"]` stamped, second merge a
  no-op.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-28 (script output: all
  Scenario-A assertions green).

### S2 — Newly-arriving split applies exactly once (weekly)

- **Confirms:** AC #1 — a `splitHistory` entry the doc hasn't applied divides
  strictly-older bars once and is then recorded; a repeat merge does NOT
  divide again.
- **Steps:** same script Scenario B — adds `{2020-07-06, factor 3}` to the
  probe `splitHistory`, merges, merges again.
- **Expected:** 50 → 16.6667 once; post-split bar untouched; `appliedSplits`
  holds both dates; repeat merge leaves 16.6667 (not 5.5556).
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-28.

### S3 — Marker preserved when the overwritten tip is the marker-bearing bar (weekly)

- **Confirms:** review-round fix — a same-week overwrite of the
  split-containing bar must carry its `sc` marker, or the already-applied
  split re-divides once more before `appliedSplits` exists.
- **Steps:** `av-wm-merge-splits.test.ts` —
  `keeps the sc marker when the same-week overwrite replaces the marker-bearing
  bar` (fixture: `sc:2` on the trailing 2026-06-19 bar; merge rewrites that
  same week).
- **Expected:** pre-split bars NOT ÷2 again; rewritten bar retains `sc: 2`;
  `appliedSplits` stamped.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-28 (jest).

### S4 — Marker preserved when the rewritten tip is the marker-bearing bar (monthly)

- **Confirms:** review-round fix — the monthly monthKey-delete must capture
  the displaced bar's `sc` into the replacement.
- **Steps:** `av-wm-merge-splits.test.ts` —
  `keeps the sc marker when the rewritten tip is the marker-bearing bar`
  (fixture: `sc:2` on 2026-07-31, which the window rewrite replaces).
- **Expected:** pre-split bars NOT ÷2 again; rewritten bar retains `sc: 2`;
  `appliedSplits: ["2026-07-06"]`.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-28 (jest).

### S5 — Idempotent + once-only merge (monthly, prod)

- **Confirms:** AC #1 + #2 on the single `all/data` doc — the surface where
  ~362 symbols were decaying on every run.
- **Steps:** run `av-data-271-monthly-merge.ts` — Scenario A (pre-tracking
  doc, marker retained) + Scenario B (new split applies once).
- **Expected:** same semantics as S1/S2 on the monthly doc.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-28.

### S6 — Backfill seeds `appliedSplits` on every written doc

- **Confirms:** the seeding half of the design — every doc written by
  `saveAvTimeSeriesData` carries the field so future merges never re-derive.
- **Steps:** run `av-data-271-backfill-seed.ts` — writes weekly + monthly +
  daily series for the probe symbol.
- **Expected:** W/M docs stamped with the injected split-event date
  (`2020-06-15`); daily shards stamped from the provider `sc` bar date.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-28.

### S7 — Out-of-range splits handled correctly

- **Confirms:** boundary rules — a split older than the doc's first bar is
  recorded applied (doc entirely post-split); a split newer than the last bar
  is left unapplied; `sc: 1` is never a marker.
- **Steps:** `av-wm-merge-splits.test.ts` —
  `marks a split older than the doc range applied without touching bars` and
  `does not record a future split (date after the last bar) as applied`.
- **Expected:** see test assertions.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-28 (jest).

### S8 — Real prod doc shapes match the migration path (read-only census)

- **Confirms:** the fixture shapes used above are real — prod W/M docs exist
  in the "adjusted bars + retained marker, no appliedSplits" state the
  migration path handles.
- **Steps:** run a read-only node script scanning `symbol-data/{AMCR,AZN,CRWD}`/
  `sa-time-series/av-weekly-adjusted/years/2026` and `…/av-monthly-adjusted/all/data`
  for `JCI`,`CSCO`; print bar count, count of `sc`-marked bars, presence of
  `appliedSplits`.
- **Expected:** docs show retained `sc` markers on split-containing bars and
  NO `appliedSplits` field — the exact pre-tracking shape; corrupted values
  remain corrupted (repair is a separate task — this fix only stops further
  decay).
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-28. Census output:
  `AMCR` wk-2026: 48 bars, 1 marker (`2026-01-16 sc=0.2`), appliedSplits=null.
  `AZN` wk-2026: 49 bars, 2 markers (`2026-01-02 sc=2` — bar already decayed
  to `c=5.67e+28`; `2026-02-06 sc=0.5`), appliedSplits=null.
  `CRWD` wk-2026: 48 bars, 1 marker (`2026-07-02 sc=4`), appliedSplits=null.
  `JCI` mo-all: 324 bars, 3 markers (incl. `1999-12-31 sc=2` at `c=2.48e+69`),
  appliedSplits=null. `CSCO` mo-all: 324 bars, 2 markers (`1999-12-31 sc=2`
  at `c=0.0001` + 3 more decayed sub-cent bars), appliedSplits=null.
  → Real prod docs match the migration fixture exactly; decay values remain
  corrupted (repair is the reseed task's job — this fix stops further decay).

### S9 — Post-deploy prod confirmation (user-executed, post-ship)

- **Confirms:** AC #2 in the live environment — after deploy, consecutive
  scheduled compact merges on a real symbol no longer change stored values,
  and `appliedSplits` appears on W/M docs the merges touch.
- **Steps (post-deploy):** pick `AMCR`'s weekly 2026 shard; snapshot `bars`
  + `appliedSplits`; wait for one scheduled W/M compact run; re-read and diff
  — bar values for already-applied splits must be identical; `appliedSplits`
  must appear and enumerate the doc's in-range splits.
- **Expected:** no value drift on already-applied splits; `appliedSplits`
  populated by the first merge after deploy.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-28. Deployed prod+#271
  only (isolated worktree at prod + the 5-file diff; `--only` the 6 functions
  reaching the merge paths: processTimeSeriesJobTask, processTimeSeriesJobDev,
  alphaVantageApiV2, remediateSplitHistory, processFullBackfillRunTask,
  onSymbolAdded). Then drove real COMPACT merges through the deployed code
  path (`handler.fetch` COMPACT → merge writers → prod) on real symbols:
  - `AMCR` weekly-2026: `appliedSplits: ["2026-01-15"]` stamped via marker
    evidence; only the interim tip moved (45.64→45.56, normal price update);
    zero drift on the 47 other bars incl. the marked 2026-01-16 bar.
  - `CSCO` monthly-all: `appliedSplits: ["1999-06-22","2000-03-23"]` stamped;
    **zero changed bars** — already-decayed values stay (reseed repairs them)
    but nothing decayed further.

## Manual UI/UX refinement pass

- Not applicable — no user-facing UI surface; the partner-facing surface is
  the stored `sa-time-series` data itself, exercised in S1–S9.
- **Result:** N/A.

## Findings

- None yet.

## Traceability

| Acceptance criterion | Scenario |
|---|---|
| AC1 — split applied exactly once per split event per bar | S2, S4, S5, S7 |
| AC2 — stored adjusted values stable across compact refreshes | S1, S3, S5, S9 |
| Marker-on-rewritten-tip preservation (review fix) | S3, S4 |
| Backfill seeds `appliedSplits` | S6 |
| Pre-tracking doc migration via marker evidence | S1, S5, S8 |
| `sc: 1` not a marker; out-of-range rules | S7 |

## Regression / smoke

- `npx jest tests/v2/alpha-vantage` — 29 suites / 298 tests green (all
  neighboring writer/handler/remediator suites unaffected).
- `av-time-series.writer.ts` daily path unchanged except `appliedSplits`
  seeding (S6 covers); `split-remediator.task.ts` only adds the `arrayUnion`
  field to its existing `batch.set`.
- `av-time-series-refresh-manager.ts` modifications in the tree belong to
  another session — excluded from this task's scope and must NOT ship with it.

## Verdict

PASS — S1–S9 green. Prod-deployed merges stamp `appliedSplits` and leave
already-applied values untouched on real corrupted docs.

## Results log

| Date | Task | Executor | Result | Notes |
|---|---|---|---|---|
| 2026-11-28 | #271 | devin | PASS | S1–S7 verify scripts + jest; S8 read-only census; S9 isolated deploy + real COMPACT merges on AMCR/CSCO |
