# Task #272 — W/M merge writers append stale/interim bars (ghost bars)

Topic #270 — Time-series data integrity · Domain: ALPHA-VANTAGE-DATA · Type: BUG fix

Verifies that the weekly/monthly merge writers can no longer create
"ghost bars" — duplicate or stale-interim bars buried inside a stored
series — and that the one-bar-per-calendar-period invariant holds across
the prod universe.

## Prerequisites

- ADC credentials with access to the prod project. Default ADC may resolve
  the dev project — run with `GCLOUD_PROJECT=alpha-vantage-proxy-api`:

  ```powershell
  $env:GCLOUD_PROJECT="alpha-vantage-proxy-api"
  cd functions
  npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-272-ghost-guard.ts
  ```

## Scripts

### 1. `av-data-272-ghost-guard.ts` — merge-path ghost guard (mutating)

```bash
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-272-ghost-guard.ts
```

- **Covers:** `mergeWeeklyCompactWindowIntoShards`
  (av-weekly-bar.writer.ts) + `mergeMonthlyCompactWindowIntoAllDocs`
  (av-monthly-bar.writer.ts).
- **Weekly Scenario A (stale-window no-op):** seeds a finalized tip, then
  replays an OLD snapshot whose last bar dates behind the stored tip.
  - PASS: the stale window's bars are all gated — no bar appended behind
    the tip, stored values unchanged.
  - FAIL: an interior bar appears before the tip (the pre-fix ghost).
- **Weekly Scenario B (prior-week heal):** merges a window whose
  next-to-last bar is an unfinalized prior-week interim.
  - PASS: the prior week is overwritten by the fresher incoming bar
    (heals the missed-Friday-close case); tip advances.
- **Weekly Scenario C (cross-shard straddle):** seeds a year-boundary
  ghost — a same-week remnant bar in the PRIOR year's shard — then merges
  the window carrying that week's bar.
  - PASS: the remnant is swept out of the prior-year shard; exactly one
    bar remains for the straddle week.
- **Monthly Scenario A (stale-window revert guard):** seeds a finalized
  tip month, then replays an old interim snapshot of that month.
  - PASS: stored final not reverted by the stale window.
- **Monthly Scenario B (in-month heal):** a fresh interim snapshot of the
  current tip month still overwrites in place (interim lifecycle intact).
- **Teardown:** deletes `symbol-data/VERIFY-272` and its
  `sa-time-series/av-{weekly,monthly}-adjusted` docs. Also runs on entry
  so leftovers from an aborted run are cleaned.

### 2. `av-data-272-ghost-census.ts` — universe invariant census (read-only)

```bash
# Full universe (~931 symbols, a few minutes)
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-272-ghost-census.ts

# Single-symbol spot check (cheap — post-repair assertion)
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-272-ghost-census.ts --symbol=AMCR
```

- **Read-only** against prod; no writes, no teardown needed.
- **Weekly:** merges every year shard per symbol and flags any two bars
  sharing a Monday-anchored calendar week (`weekly-dup`) — catches
  within-shard ghosts AND cross-shard straddle remnants. Also reports
  `weekly-interim-remainder` (informational): a sole bar of a closed week
  that is NOT marked final even though real trading days remained in that
  week — the missed-close signature. Holiday-shortened weeks (Good
  Friday, Jul 3, Juneteenth, early closes) are excluded via the market
  holiday calendar — their next trading day lands in the following week.
- **Monthly:** flags any two bars sharing a calendar month
  (`monthly-dup`) on the `all/data` doc.
- **Gate:** exits 1 on any `*-dup` finding (permanent ghost until
  repaired). Interim remainders print but do not fail.

## Run order

1. `av-data-272-ghost-guard.ts` — proves the merge paths can't create new
   ghosts (16 checks, self-cleaning).
2. `av-data-272-ghost-census.ts` — measures existing damage; re-run
   post-reseed (or post-repair) with `--symbol=` per repaired symbol to
   assert clean.

## Failing result

- `FAIL:` lines in ghost-guard exit 1 and attempt cleanup — inspect the
  printed bars for the regression mechanism (appended-behind-tip =
  staleness gate regressed; reverted-to-interim = monthly gate
  regressed; two same-week bars = dedupe/sweep regressed).
- Census `FAIL:` means the invariant is still violated somewhere —
  remaining symbols need the reseed/repair pass the issue describes.
