**Topic:** Time-series data integrity  
**Topic Slug:** time-series-data-integrity  
**Issue:** #319  
**Topic Parent:** #270  
**Task:** #272  
**Domain:** PARTNER  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-11-30  
**Last Updated:** 2026-11-30  

# UAT — W/M merge ghost bars — stale/out-of-order merges leave permanent interim bars mid-tail (#272)

## Scope

Task #272 fixes ghost bars in the W/M compact merge writers: a merge running
with a stale/out-of-order compact window appended a bar behind the stored tip
that `sort()` buried mid-tail — a permanent interior ghost (prod census: 260
one-bar-per-period violations across 931 symbols). Inverse variant: a missed
Friday merge left a week's Thursday interim unfinalized forever because only
the window's last bar was written. Monthly stale windows reverted finalized
months to interim snapshots. The fix: last-2 window-bar processing (prior-week
heal), per-bar period dedupe displacing ALL same-week/month stored bars,
staleness gate (incoming bar older than newest stored same-period bar → skip),
`sc`/`ac`/`dv` provenance carry onto the replacement bar, cross-shard
straddle-week sweep in BOTH directions (forward: new-year bar sweeps prior-year
remnant; reverse: stale prior-year replay skipped when the newer shard owns
the week), and sweeps deferred until after the authoritative shard write
commits.

Also in this change (discovered during census work): `nextTradingDay`/
`prevTradingDay` NYSE-holiday off-by-one fixed — holidays were never skipped,
mis-stamping `barStatus` on holiday-adjacent boundaries.

Task acceptance criteria (from #272):
1. Strict one-bar-per-calendar-week/month invariant (incl. cross-shard).
2. A stale/out-of-order merge is a no-op — never an append behind the tip.
3. Post-reseed assertion of the invariant exists (the ghost census).

Review-round fixes this UAT also confirms:
- Reverse straddle: stale prior-year-dated replay of a swept straddle week
  cannot resurrect the cross-shard dup (next-year shard is authoritative).
- Write ordering: prior-shard sweep runs only AFTER the authoritative shard
  write — a mid-failure leaves a benign dup, not a missing week.
- Displaced bars donate `ac`/`dv`/`sc` provenance to the replacement
  (`barStatus` deliberately not inherited).
- Guard script cleans up VERIFY-272 even on assertion failure.

Descoped (documented in review doc, accepted here):
- Existing prod ghosts (260 violations) remain until the W/M reseed ops step —
  this fix prevents new ghosts; the census is the reseed's assertion tool.
- Missed closes >1 compact window back never self-heal (same reseed coverage).
- No-transaction read-modify-write across merge writers — pre-existing
  pattern; racing merges can lost-update (accepted risk, flagged for a future
  hardening task).

## Prerequisites

- Repo: `av-proxy-api`, branch `prod`, working tree containing the #272 fix.
- Auth: `GCLOUD_PROJECT=alpha-vantage-proxy-api` + Application Default
  Credentials with Firestore **read/write** on the prod project
  (`gcloud auth application-default login`).
- Tooling: `cd functions && npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json`.
- Probe data: scripts create + delete `symbol-data/VERIFY-272` and its
  `sa-time-series` subtree in prod. Safe to run any time; self-cleaning
  (failures collected, cleanup runs before exit).
  Guide: `functions/scripts/verify/av-data-272.md`.
- Concrete example symbols for the read-only census (prod-confirmed
  anomalies): `AEP` (weekly-dup `11-20 bs=1` + `11-20 bs=-`), `AMCR` (clean
  control).

## Getting to the feature

There is no UI surface — the feature is the stored data in prod Firestore
plus the writer functions that maintain it. Entry point: the two verify
scripts under `functions/scripts/verify/` and the read-only census.
Every scenario below is executed verbatim from `functions/` in a bash shell
with `NODE_OPTIONS="--require C:\Users\bob\.config\node\ipv4-only.cjs"`.

## Automated evidence (executed this session)

- `npx jest` — 118 suites / 1413 tests green (incl. 11 in
  `av-wm-merge-ghost-bars.test.ts`, 11 in `bar-status.service.test.ts`).
- `npx tsc --noEmit` — clean.
- `av-data-272-ghost-guard.ts` — 17/17 checks PASS vs prod (2026-11-30).
- `av-data-272-ghost-census.ts` — read-only prod runs: full universe
  (931 symbols: 260 violations + 3265 interim remainders) and `--symbol=AEP`
  (1 known weekly-dup correctly flagged, exit 1).
- `bar-status` trading-day fix verified live: `nextTradingDay('2021-12-23')`
  → `2021-12-27` (was `2021-12-24` — Christmas-observed holiday now skipped).

## Scenarios

### S1 — Stale-window no-op (weekly, prod)

- **Confirms:** AC #2 — a merge whose window's last-2 bars are older than the
  stored tip must not append behind it.
- **Steps:** run `av-data-272-ghost-guard.ts` — Weekly Scenario A seeds a
  finalized tip + replays an old snapshot.
- **Expected:** `bars` unchanged (no interior ghost, stored final not
  reverted, tip unchanged).
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-30 (guard checks
  `weekly A` ×4 green).

### S2 — Missed-close heal (weekly, prod)

- **Confirms:** inverse variant — a week left interim (Thursday label) is
  replaced by the final bar the next fresh window carries (last-2 processing).
- **Steps:** same script — Weekly Scenario B.
- **Expected:** `11-19` interim replaced in place by `11-20` final; tip
  advances; `bars` count unchanged.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-30 (`weekly B` ×3 green).

### S3 — Cross-shard straddle sweep (weekly, prod)

- **Confirms:** AC #1 across a year boundary — a same-week interim in the
  prior-year shard is swept when the week's bar lands in the new-year shard,
  even when the new-year shard already holds bars.
- **Steps:** same script — Weekly Scenario C (seeds `2025-12-31` remnant +
  merges `2026-01-02`).
- **Expected:** prior shard = `[12-19, 12-26]`; new shard =
  `[01-02, 01-09]`; `aFH mWCWIS straddle_sweep` log fires.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-30 (`weekly C` ×2
  green; sweep log observed in prod output).

### S4 — Reverse straddle: stale replay cannot resurrect (weekly, prod)

- **Confirms:** review-round fix — after C, a fully-stale window replaying a
  prior-year-dated interim of the same straddle week must be skipped (the
  newer shard is authoritative) — not re-appended.
- **Steps:** same script — Weekly Scenario D (replays `2025-12-30` after the
  sweep).
- **Expected:** prior shard stays `[12-19, 12-26]` — no resurrection.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-30 (`weekly D` green).

### S5 — Stale-window revert guard + heal (monthly, prod)

- **Confirms:** AC #1 + #2 on the `all/data` doc — a stale window must not
  revert stored finals to interim snapshots; a fresh prior-month bar still
  heals a missed month-end close.
- **Steps:** same script — Monthly Scenarios A + B.
- **Expected:** stored `05-29`/`06-30` finals intact through a stale
  `[05-15, 06-15]` window; `06-29` interim healed to `06-30` final on the
  fresh window.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-30 (`monthly A` ×4 +
  `monthly B` ×3 green).

### S6 — Unit coverage of the invariant (jest)

- **Confirms:** AC #1 + #2 at the writer seam — stale-window no-op, same-date
  overwrite heal, prior-week heal, week advance, straddle sweep, multi-dup
  displacement collapse, reverse-straddle skip, legit prior-shard interim
  placement, `sc` carry; monthly revert guard + heal. Plus `nextTradingDay`/
  `prevTradingDay` NYSE-holiday pins (Christmas-observed, Juneteenth, Jul-4,
  Thanksgiving, MLK, Good Friday — the only computed holiday).
- **Steps:** `npx jest tests/v2/alpha-vantage/firestore/av-wm-merge-ghost-bars.test.ts tests/v2/common/bar-status.service.test.ts`
- **Expected:** 22 tests green.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-30 (22/22; full suite
  1413/1413, tsc clean).

### S7 — Census as the invariant assertion (prod, read-only)

- **Confirms:** AC #3 — the census enforces one-bar-per-period across the
  universe (weekly-dup incl. cross-shard straddles + monthly-dup → exit 1)
  and reports interim remainders informationally without holiday
  false-positives.
- **Steps:** `av-data-272-ghost-census.ts` (full run) and `--symbol=AEP`.
- **Expected:** known violations flagged (AEP's `11-20` dup → exit 1);
  legit extraordinary closures (`2001-09-10` 9/11 week, `2004-06-10` Reagan
  funeral) appear only as informational remainders — holiday-shortened weeks
  (Good Friday, Jul 3, Juneteenth) NOT flagged.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-30. Full run: 260
  violations + 3265 remainders (pre-existing damage — reseed scope). AEP
  spot-check: 1 weekly-dup + 2 legit remainders.

### S8 — Post-deploy prod confirmation (post-ship)

- **Confirms:** AC #1 + #2 in the live environment — after deploy, scheduled
  W/M compact merges on a real symbol create no new interior/interim ghosts;
  the post-reseed census trends to zero violations.
- **Steps (executed):** isolated deploy, mirroring #271 S9. Created
  `av-272-deploy` worktree at prod HEAD `0c51d74` + only the 4 #272 src
  files (writers, split-math, bar-status.service; diff verified byte-equal
  to the working-tree diff, foreign files excluded); `npm ci` + build;
  `firebase deploy --only` the 6 functions reaching merge paths
  (`processTimeSeriesJobTask`, `processTimeSeriesJobDev`,
  `alphaVantageApiV2`, `remediateSplitHistory`, `processFullBackfillRunTask`,
  `onSymbolAdded`) — all 6 `Successful update operation`. Then drove real
  merges through the deployed code path (merge writers → prod) on `AEP`
  via `scripts/verify/drive-272.ts`: replayed the symbol's own last-2
  stored bars through `mergeWeeklyCompactWindowIntoShards` /
  `mergeMonthlyCompactWindowIntoAllDocs` against the live 2026/all docs.
- **Expected:** no new ghost creation under the deployed code; merges
  idempotent on already-merged data.
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — PASS, 2026-11-30. Weekly drive:
  50→50 bars, drift=0, added=[], removed=[], no new dups — merge is
  idempotent on real data. Monthly drive: 324→324 bars, INVARIANT-OK,
  current-month `bs=1` preserved. Observation: AEP's pre-existing
  same-date same-week pair (two bars both dated `2026-11-20`) is NOT
  collapsed — displacement only removes different-dated same-week bars;
  identical-date pairs need the reseed (residual, below). The replayed
  `2026-11-27` bar's marker changed `bs=1` → unset — consistent with the
  writer's unset-final convention already present in prod (the dup pair
  itself is `bs=1`/unset mixed).

## Manual UI/UX refinement pass

- Not applicable — no user-facing UI surface; the partner-facing surface is
  the stored `sa-time-series` data itself, exercised in S1–S7.
- **Result:** N/A.

## Findings

- Deferred ops: W/M reseed for the 260 pre-existing violations (census is the
  post-reseed assertion; re-run `--symbol=` per repaired symbol).
- Residual: merges do not collapse exact same-date same-week pairs (e.g.
  AEP's two `2026-11-20` bars — `bs=1`/unset). Upsert-by-date treats them
  as the same bar and updates in place; the pair persists until reseed.
- Accepted risk: no-transaction read-modify-write across merge writers
  (pre-existing pattern; flagged for a future hardening task).
- Observable downstream (intended): `time-series-run-completion.publisher.ts`
  and `intraday-snapshot-jobs.aggregator.ts` emit corrected trading-day values
  on holiday-adjacent days.

## Traceability

| Acceptance criterion | Scenario |
|---|---|
| AC1 — one-bar-per-week/month incl. cross-shard | S3, S4, S6, S7 |
| AC2 — stale/out-of-order merge is a no-op | S1, S4, S5, S6 |
| AC3 — post-reseed assertion exists | S7 (+S8 execution) |
| Inverse-variant missed-close heal | S2, S5, S6 |
| Reverse-straddle guard (review fix) | S4, S6 |
| Write ordering (review fix) | S3 (sweep log + deferred-write order in code) |
| Holiday barStatus correctness | S6 (unit pins), S8 (live observation) |
| Provenance carry (ac/dv/sc) | S6 (sc-carry test) |

## Regression / smoke

- `npx jest` — 118 suites / 1413 tests green (all neighboring
  writer/handler/remediator/aggregator suites unaffected).
- `cleanup-weekly.ts` now imports `weekStart` from bar-status.service —
  identical implementation; its scan semantics unchanged.
- `intraday-snapshot-jobs.aggregator.ts` + `time-series-run-completion.publisher.ts`
  consume the fixed trading-day helpers — intended semantic improvement on
  holiday boundaries (flagged in Findings).
- `functions/scripts/verify/run-all.ts` + README `#305` rows +
  `planning/bar-status-plan.md` edits belong to other sessions — excluded
  from this task's scope and must NOT ship with it.

## Verdict

PASS — all scenarios executed and green: S1–S5 ghost-guard 17/17 on prod,
S6 unit/integration 1413/1413 + typecheck, S7 census (full + AEP) vs prod,
S8 isolated deploy + real-symbol merge drives idempotent with no new
ghosts. The W/M reseed stays a separate ops step; the same-date-pair
residual is recorded in Findings.

## Results log

| Date | Task | Executor | Result | Notes |
|---|---|---|---|---|
| 2026-11-30 | #272 | devin | PASS | S1–S5 guard 17/17 + S6 jest + S7 census + S8 isolated deploy (6 fns) & AEP W/M drives (0 drift, 0 new dups) |
