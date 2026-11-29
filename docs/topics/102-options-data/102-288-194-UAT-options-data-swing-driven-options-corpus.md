**Topic:** Swing-driven options corpus platform  
**Topic Slug:** swing-driven-options-corpus  
**Issue:** #288  
**Topic Parent:** #102  
**Task:** #194  
**Domain:** OPTIONS-DATA  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-11-28  
**Last Updated:** 2026-11-28  

# UAT — Task #194 (Finalize corpus run status on item drain)

## Scope

`options_corpus_runs/{runId}.status` never reached a terminal state — every
dispatched run sat `'in_progress'`/`'planned'` forever and dead `pending` items
were indistinguishable from live work (50 legacy zombie runs in prod).

Delivered (option (c) — worker fast-path + sweep backstop):

- `corpus-run-finalize.service.ts` — `finalizeRunIfDrained` (verdict derived from
  **item statuses**: `'failed'` only when zero `success`/`skipped` items; `dryRun`
  runs always `'completed'`) and `reconcileRunFinalization` (scans non-terminal
  runs, finalizes drained ones, reaps `pending`/`in_progress`/`failure` items on
  stale>24h runs to `permanent_failure`/`run-abandoned`, per-run error
  isolation, `lastReapedAt` so reaping never self-resets staleness).
- `corpus-seed.worker.ts` — drain check on all four terminal paths (incl.
  already-recorded early return), warn-swallowed, skipped on retry enqueue.
- `corpus-sweep.core.ts` + scheduler — `finalizeRuns` dep wired to the weekday
  21:00 PT sweep; `checked`/`failed` counts surfaced in result + warn log.
- Producer-side: `createRunPlan` writes items before the run doc (dryRun plans
  get `'planned'` items); pilot persists only the dispatched `missing` set and
  `dryRun` writes nothing.
- Verify script `options-data-194-run-finalize.ts` — dry census + `--apply`
  reconcile, sharing canonical consts with the service.

Acceptance criteria from issue #194:

1. Runs that fully drain reach a terminal status (`'completed'`; `'failed'` only
   if every item failed — mixed results still `'completed'`).
2. Crashed/abandoned runs with dead items get reconciled, not left
   `'in_progress'` forever.
3. No re-dispatch side effects — finalization is status-only.
4. Unit tests + verify script; post-fix, stale `'in_progress'` runs with zero
   non-terminal items stop accumulating.

## Prerequisites

- Repo `av-proxy-api`, branch `prod`, `cd functions`
- `npx jest` / `npx tsc --noEmit` (no emulator — tests are dependency-injected)
- For S1 only: `GCLOUD_PROJECT=alpha-vantage-proxy-api`, ADC with Firestore
  read, and on this host `NODE_OPTIONS='--require C:\Users\bob\.config\node\ipv4-only.cjs'`

## Getting to the feature

No UI route — the change lives in the Cloud Tasks worker, the sweep scheduler,
and Firestore run/item docs. All checks are command-line:

```powershell
cd C:\aa\projects\av-proxy-api\functions
```

## Automated evidence

| Evidence | Command | Result |
|---|---|---|
| Unit + integration tests | `npx jest` | 111 suites / 1,346 tests — all green |
| Typecheck | `npx tsc --noEmit` | clean (exit 0) |
| Prod census (read-only) | `scripts/verify/options-data-194-run-finalize.ts` | 50 non-terminal runs = 32 DRAINED + 18 STALE-DEAD + 0 LIVE — `=== All checks passed ===` |
| Review doc | `102-149-194-CODE-REVIEW-*.md` | PASS — 3 axes, all majors fixed |

## Scenarios

### S1 — Prod census confirms the bug and the heal plan

Confirms the field-level precondition: real prod runs exist in exactly the two
non-terminal shapes the fix targets.

- **Steps:** `npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json
  scripts/verify/options-data-194-run-finalize.ts` (dry mode, read-only).
- **Expected:** every non-terminal run classified `DRAINED` (zero non-terminal
  items) or `STALE-DEAD` (stale + dead items remain) or `LIVE`; script exits
  `=== All checks passed ===`.
- **Result:** **PASS** — 50 runs: 32 DRAINED, 18 STALE-DEAD, 0 LIVE; two ~129-
  symbol pilot zombies (`md300-pilot`, `md300-dry-pilot`) carry the bulk of dead
  items. Post-deploy these are healed by `--apply` (post-deploy checklist).

### S2 — Status-derived terminal verdict

- **Steps:** `npx jest tests/v2/historical-options-corpus/corpus-metadata.service.test.ts`
- **Expected:** fully-drained run → `'completed'`; run whose items all failed →
  `'failed'`; mixed success+failure → `'completed'`; `dryRun` run →
  `'completed'` even with failed items; verdict independent of run-doc counters
  (counter-divergence cases).
- **Result:** **PASS** — including counter-vs-status divergence coverage added
  during review.

### S3 — Worker fast-path finalizes on drain

- **Steps:** `npx jest tests/v2/historical-options-corpus/corpus-seed.worker.test.ts`
- **Expected:** each terminal item write (success, permanent failure,
  already-recorded early return) triggers `tryFinalizeRun`; a retry enqueue does
  NOT (item still live); a finalize error is warn-swallowed and never fails the
  item write.
- **Result:** **PASS**.

### S4 — Backstop reconciles drained and stale-dead runs

- **Steps:** same `corpus-metadata.service.test.ts` — `reconcileRunFinalization`
  block.
- **Expected:** drained run finalized; stale run's `pending`/`in_progress`/
  `failure` items reaped to `permanent_failure`/`run-abandoned` then finalized;
  reap loops past the 500-item batch up to a 5,000/run budget; items with a
  fresh `attemptedAt` are skipped; `lastReapedAt` (not `updatedAt`) records the
  reap; one poison run cannot stall the scan (isolated into `failed[]`);
  already-terminal runs untouched.
- **Result:** **PASS** — 16/16 cases incl. multi-batch reap, budget, fresh-touch
  skip, poison-run isolation.

### S5 — Sweep wiring surfaces reconcile failures

- **Steps:** `npx jest tests/v2/historical-options-corpus/corpus-sweep.core.test.ts`
- **Expected:** `finalizeRuns` dep invoked with the sweep window; a throw is
  warn-swallowed and does not fail the sweep; `runFailures` checked/failed
  counts appear in the result and log line.
- **Result:** **PASS**.

### S6 — Pilot persists only dispatched items; dryRun writes nothing

- **Steps:** `npx jest tests/v2/historical-options-corpus/pilot.service.test.ts`
- **Expected:** pivot and calendar branches persist only `missing` items
  (covered dates never become dead `pending`); `dryRun` performs zero writes;
  resume path returns the persisted run without recreating items.
- **Result:** **PASS**.

### S7 — Full regression

- **Steps:** `npx jest` + `npx tsc --noEmit`.
- **Result:** **PASS** — 111/1,346 green, typecheck clean.

## Manual UI/UX refinement pass

Not applicable — no user-facing surface. Observable surfaces are Firestore
run/item docs, Cloud Logging (`run finalized`, `reap`, sweep warn), and the
coverage report's run-state field — covered by S1–S5 and the post-deploy checks.

## Post-deploy verification (run after `/proj ship`, not a gate item)

- [ ] `options-data-194-run-finalize.ts --apply` — reconciles the 50 legacy
      zombies (~39k dead items; pilot zombies reap ≤5,000 items/pass so need
      repeated `--apply`/sweep passes to fully drain).
- [ ] Spot-check a finalized run doc: terminal status + counters preserved;
      reaped items show `permanent_failure` / `run-abandoned` / `lastReapedAt`.
- [ ] `md300-dry-pilot` finalizes `'completed'` (dryRun can never be `'failed'`).
- [ ] Next weekday 21:00 PT sweep log carries `runFailures: checked=N failed=0`.
- [ ] Re-run dry census a week post-deploy: **DRAINED must not accumulate**
      (worker fast-path + backstop keep pace); new runs reach terminal status.
- [ ] Confirm reaped `permanent_failure` items are picked up by the #220-style
      reconciler if their dates are real coverage gaps (intended heal).

## Findings

- None blocking. Documented limitation from review: `enqueueTask`-throw edge in
  the worker can leave one `in_progress` item until the backstop pass —
  self-heals, no action.

## Traceability

| Acceptance criterion (issue #194) | Scenario |
|---|---|
| 1. Drained runs reach terminal; `'failed'` only if all failed | S2, S3 |
| 2. Crashed/abandoned runs reconciled | S4, S5 |
| 3. No re-dispatch side effects | S3 (status-only writes), S6 (no extra items persisted) |
| 4. Unit tests + verify script; no accumulation post-fix | S1, S7 + post-deploy census re-check |

## Regression / smoke

- [x] Full jest suite green — 1,346 tests, no regressions
- [x] `createRunPlan` item-before-run ordering — planner/reconcile/fanout tests green
- [x] Pilot `planCorpusRun` resume contract preserved (existing run returns persisted items)
- [x] Sweep `runCorpusSweep` result/log contract extended, not broken
- [x] Fake-Firestore subcollection leak fixed — no phantom run docs in tests

## Verdict

**PASS** — all seven scenarios green with evidence; no UI surface; 50 legacy
zombie runs documented for the post-deploy `--apply` window.

## Results log

| Scenario | Result | Evidence |
|---|---|---|
| S1 prod census | PASS | 50 runs = 32 DRAINED + 18 STALE-DEAD + 0 LIVE; `=== All checks passed ===` |
| S2 status verdict | PASS | `corpus-metadata.service.test.ts` green (incl. counter-divergence) |
| S3 worker fast-path | PASS | `corpus-seed.worker.test.ts` green |
| S4 backstop reconcile | PASS | reconcile block 16/16 (reap, budget, fresh-touch, poison isolation) |
| S5 sweep wiring | PASS | `corpus-sweep.core.test.ts` green |
| S6 pilot persistence | PASS | `pilot.service.test.ts` green (missing-only, dryRun zero-writes) |
| S7 full regression | PASS | 111 suites / 1,346 tests + `tsc` clean |
