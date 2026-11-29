# Task #271 — W/M merge writers re-apply split adjustments (decay)

Topic #270 — Time-series data integrity · Domain: ALPHA-VANTAGE-DATA · Type: BUG fix

Verifies that the weekly/monthly merge writers apply each recorded split
exactly once per series doc, that stored `sc` markers cannot trigger
re-division on repeat merges, and that `saveAvTimeSeriesData` seeds
`appliedSplits` on every doc it writes — all for real against prod
Firestore on the probe symbol `VERIFY-271`.

## Prerequisites

- ADC credentials with access to the prod project. Default ADC may resolve
  the dev project — run with `GCLOUD_PROJECT=alpha-vantage-proxy-api`:

  ```powershell
  $env:GCLOUD_PROJECT="alpha-vantage-proxy-api"
  cd functions
  npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-271-weekly-merge.ts
  ```

## Scripts

### 1. `av-data-271-weekly-merge.ts` — weekly merge idempotency (mutating)

```bash
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-271-weekly-merge.ts
```

- **Covers:** `mergeWeeklyCompactWindowIntoShards` (av-weekly-bar.writer.ts)
- **Scenario A:** seeds `symbol-data/VERIFY-271` with `splitHistory:
  [{date:'2020-06-15', factor:2}]` and the 2020 year shard in post-backfill
  state (pre-split bars already divided, split-week bar retains `sc:2`, no
  `appliedSplits`). Merges a new week twice.
  - PASS: pre-split bars unchanged, `appliedSplits: ['2020-06-15']` stamped,
    second merge a complete no-op.
  - FAIL: any pre-split bar value changed (re-division/decay), missing or
    wrong `appliedSplits`, or a duplicated week.
- **Scenario B:** adds `{date:'2020-07-06', factor:3}` to `splitHistory`,
  merges the containing week twice.
  - PASS: pre-split bars divided by 3 exactly once
    (`appliedSplits: ['2020-06-15','2020-07-06']`), repeat merge stable.
  - FAIL: bars divided twice (values ≈ original ÷ 9), or split not applied.
- **Teardown:** deletes `symbol-data/VERIFY-271` and
  `sa-time-series/av-weekly-adjusted/years/2020`. Also runs on entry so
  leftovers from an aborted run are cleaned.

### 2. `av-data-271-monthly-merge.ts` — monthly merge idempotency (mutating)

```bash
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-271-monthly-merge.ts
```

- **Covers:** `mergeMonthlyCompactWindowIntoAllDocs` (av-monthly-bar.writer.ts)
- Identical scenarios on the `all/data` doc (split-month marker on
  `2020-06-30`, new split `2020-09-07` x3).
- **Teardown:** deletes `symbol-data/VERIFY-271` and
  `sa-time-series/av-monthly-adjusted/all/data`.

### 3. `av-data-271-backfill-seed.ts` — appliedSplits seeding (mutating)

```bash
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-271-backfill-seed.ts
```

- **Covers:** `saveAvTimeSeriesData` (av-time-series.writer.ts) for WEEKLY,
  MONTHLY, DAILY.
  - WEEKLY: injected split stamps `appliedSplits: ['2020-06-15']` on every
    written year shard — including a shard entirely after the split.
  - MONTHLY: same on the `all/data` doc.
  - DAILY: provider `splitCoefficient` markers seed `appliedSplits` from the
    ex-date bar's `d`.
  - Pre-split bars are divided exactly once in all three intervals.
- `skipSplitPersistence: true` is passed so no `split-events` docs are
  written.
- **Teardown:** deletes `symbol-data/VERIFY-271`, the three
  `sa-time-series/{endpoint}` parent docs, `years/{year}` shards, and
  `all/data`.

## Run order

1. `av-data-271-backfill-seed.ts` — proves backfill writes carry the
   tracking field the merge writers consume.
2. `av-data-271-weekly-merge.ts`
3. `av-data-271-monthly-merge.ts`

Each script is self-contained (own probe docs, own teardown) and can run
independently, but the merge scripts exercise the prod-realistic state of
a doc written before `appliedSplits` existed — running the seed script
first validates the other half of the contract.

## Failing result

Any `FAIL:` line exits 1 and attempts cleanup. Inspect the printed bar
values — a halving/doubling of pre-split bars means the decay regression
has returned; a missing `appliedSplits` means the stamp write was dropped.
