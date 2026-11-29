# Task #194 — Corpus run-status finalization (verify guide)

`options_corpus_runs/{runId}.status` never reached a terminal state after dispatch:
runs sat `in_progress` forever, and crashed/abandoned runs left dead
`pending`/`in_progress`/`failure` items indistinguishable from live work. The fix
has two layers:

- **Worker fast-path** — `seedCorpusItem` calls `finalizeRunIfDrained` after every
  terminal item write (success, skipped, permanent_failure) and on the
  already-recorded heal path. The last terminal item flips the run to
  `completed` — or `failed` only when *no* item succeeded or skipped (item
  statuses decide, not counters). Not called on the retry path: a `failure`
  item is still live (its re-enqueued task flips it back to `in_progress`).
- **Sweep backstop** — `sweepHistoricalOptionsCorpus` (weekdays 21:00 PT) runs
  `reconcileRunFinalization`: scans `planned`/`in_progress` runs, finalizes
  drained ones, and for stale runs (>24h without a counter bump — Cloud Tasks
  retries resolve in minutes) reaps dead items to `permanent_failure` with
  error `run-abandoned`, then finalizes. Status-only — nothing is re-enqueued.

## Script

`options-data-194-run-finalize.ts` — census + optional reconcile.

```powershell
cd functions
$env:GCLOUD_PROJECT='alpha-vantage-proxy-api'
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/options-data-194-run-finalize.ts [--apply] [--stale-hours 24] [--max-runs 50] [--item-cap 500]
```

| Flag | Purpose | Default |
|---|---|---|
| `--apply` | MUTATING — runs `reconcileRunFinalization` for real, then re-censuses | dry (read-only) |
| `--stale-hours` | Staleness bound for the STALE-DEAD class | 24 (matches #156 bound) |
| `--max-runs` | Cap on non-terminal runs scanned | 50 |
| `--item-cap` | Live-item sample cap per run (`500+` = truncated) | 500 |

Requires `GCLOUD_PROJECT=alpha-vantage-proxy-api` + ADC (Firestore read; write
under `--apply`). Not in run-all — mutating mode, run deliberately.

## Classes

- `DRAINED` — zero live items. Post-deploy these must not accumulate; the
  worker fast-path owns them and the sweep is the backstop.
- `STALE-DEAD` — live items + run untouched > stale bound. Tasks are dead; the
  backstop reaps items → `permanent_failure`/`run-abandoned` then finalizes.
  Reaped items become re-seed candidates (TERMINAL_FAILURE in the coverage
  reconciler) — that is the intended heal for genuinely missing dates; the
  gcs-hit path makes re-seeds of already-covered dates cheap.
- `LIVE` — live items + recent activity. Legitimately in flight.

## First dry run (2026-11-28, pre-deploy)

50 non-terminal runs scanned (cap hit): **32 DRAINED, 18 STALE-DEAD, 0 LIVE** —
the bug confirmed on real data, including two ~129-symbol pilot runs (age 824–831h,
500+ dead items each) and per-symbol `*-seed-*` runs (~1490h).

## Pass / fail

- **Dry:** PASS = census completes and prints classification. DRAINED/STALE-DEAD
  rows pre-deploy are expected legacy debt.
- **`--apply`:** PASS = `reconcileRunFinalization` reports + post-apply census
  has zero DRAINED and zero STALE-DEAD (only LIVE remain).

## Ops note

A single pass reaps up to `RECONCILE_RUN_MAX_REAP_PER_RUN` (5,000) dead items
per run — the giant pilot zombies drain in a handful of passes, not months.
Reaping writes `lastReapedAt`, never `updatedAt`, so a partially-reaped run
stays stale and the next pass continues immediately (post-`--apply` PASS means
"no stuck classifications", not necessarily "zero dead items" on capped runs).
The 50-run scan cap is unordered; capped sets rotate through as runs finalize.

Producer-side note: pre-#194 pilot runs persisted `pending` items for dates
already covered in GCS (only the missing set was dispatched) and calendar-mode
dry runs wrote `planned` zombies. Both fixed — the pilot now persists only the
dispatched set and dryRun plans write nothing. Existing zombie pilot runs will
finalize `failed` under the status rule (no item succeeded) — correct but worth
knowing when reading old runs.
