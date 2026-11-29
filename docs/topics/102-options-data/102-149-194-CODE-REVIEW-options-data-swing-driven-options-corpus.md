**Topic:** Swing-driven options corpus platform  
**Topic Slug:** swing-driven-options-corpus  
**Thread:** Options corpus ingest  
**Thread Slug:** options-corpus-ingest  
**Issue:** #149  
**Thread Parent:** #106  
**Topic Parent:** #102  
**Task:** #194  
**Domain:** OPTIONS-DATA  
**Type:** Code Review  
**Status:** Complete  
**Created:** 2026-11-29  
**Last Updated:** 2026-11-29  

# Code Review — Task #194 (Finalize corpus run status on item drain)

## Scope

Uncommitted working-tree change set for #194 (option (c): worker fast-path +
sweep backstop), as revised during this review:

- `functions/src/v2/historical-options-corpus/services/corpus-run-finalize.service.ts` (new) —
  `CorpusRunFinalizeService`: `finalizeRunIfDrained` (status-based verdict) +
  `reconcileRunFinalization` (drained finalize → stale reap loop → finalize) +
  exported `NON_TERMINAL_ITEM_STATUSES` / `NON_TERMINAL_RUN_STATUSES` /
  `SUCCEEDED_ITEM_STATUSES` / `RUN_FINALIZE_STALE_MS` / `RunFinalizeReport`.
- `functions/src/v2/historical-options-corpus/services/corpus-metadata.service.ts` —
  finalize methods delegated to the new service; `firestore`/`runRef`/`itemRef`
  public; `createRunPlan` writes items before the run doc and births dryRun
  plans as `completed`.
- `functions/src/v2/historical-options-corpus/services/corpus-seed.worker.ts` —
  `tryFinalizeRun` (warn-swallowed) on all 4 terminal paths + the
  already-recorded heal path; not called on retry enqueue.
- `functions/src/v2/historical-options-corpus/services/corpus-sweep.core.ts` +
  `jobs/corpus-sweep.scheduler.ts` — optional `finalizeRuns` dep wired to
  `reconcileRunFinalization`; `runsChecked`/`runFailures` surfaced.
- `functions/src/v2/historical-options-corpus/services/pilot.service.ts` —
  persists only the dispatched (missing) set, after the coverage scan;
  calendar dryRun writes nothing; existing runs are not recreated.
- `functions/src/v2/historical-options-corpus/types.ts` — `CorpusRunDoc.lastReapedAt`.
- `functions/src/v2/historical-options-corpus/services/corpus-coverage.service.ts` —
  stale comment updated (runs ARE now reconciled, on the daily sweep).
- `functions/scripts/verify/options-data-194-run-finalize.{ts,md}` + README row +
  `run-all.ts` exclusion.
- Tests: `corpus-metadata.service.test.ts` (fake-Firestore harness: direct-children
  query semantics, `batch.update`, `where`/`limit`), `corpus-seed.worker.test.ts`,
  `corpus-sweep.core.test.ts`, `pilot.service.test.ts`.

Spec source: issue #194 body; blueprint #149 IMPL doc.

## Passes

```text
First pass complete — 3 parallel axes: Standards (13 findings: file >400 lines,
counter-based 'failed' verdict contradicting "statuses are truth", non-atomic
reap/counter, duplicated consts, type-erased fixtures, coverage gaps), Spec
(all 4 ACs met; 9 findings: counter race F1, reap self-staleness F2, dryRun
zombie runs F3, run-doc-before-items race F4, already-recorded gap F5, plus
test/doc gaps) and Thermo-nuclear (4 majors: counter verdict drift, reaper
resetting its own staleness clock (~months to drain a 39k-item zombie), no
per-run error isolation, pilot never-dispatched item debt + dryRun zombies).
Starting second pass — implement every finding, then verify over updated diff.
Second pass complete — every finding traced to a fix: verdict now derived from
item statuses (success/skipped limit(1) probe), reap never bumps updatedAt
(writes lastReapedAt) and loops per-pass up to a 5000/run budget, per-run
try/catch with failed[] in the report, pilot persists missing-only and
calendar dryRun writes nothing, createRunPlan items-first + dryRun→completed,
already-recorded drain check, runDoc.id, shared exported consts, full new test
coverage incl. counter-divergence, >499 single-pass reap, budget, isolation.
Convergence: PASS — all majors/minors resolved and covered by tests; remaining
items are documented limitations (fake-batch commit semantics; post-apply
census means "no stuck classifications").
```

## Standards

- **Fixed (major-adjacent):** `corpus-metadata.service.ts` crossed the 400-line
  smell threshold → finalize logic extracted to `corpus-run-finalize.service.ts`
  (235 lines) via a type-only back-reference — no import cycle; the metadata
  service keeps its facade so call sites didn't move.
- **Fixed:** `'failed'` verdict used `failedItems >= totalItems` counters while
  the docstring claimed "item statuses are the source of truth" — now a
  `success`/`skipped` `limit(1)` item query decides; counters are observability
  only. Immune to crash-between-writes undercount and duplicate-delivery
  overcount.
- **Fixed:** reap batch and the `failedItems` counter update were two commits —
  now one batch (499 items + 1 run write = 500-op Firestore max).
- **Fixed:** status consts/staleness expression duplicated in the verify script —
  exported from the service and imported.
- **Fixed:** type-erased fixtures (`as any` statuses, `(service as any).runRef`)
  — `CorpusItemStatus[]` typing; counters via public `incrementCompleted`/
  `incrementFailed`; staleness via direct fake-doc write.
- **Fixed:** missing coverage — sweep `finalizeRuns` throw path, per-run
  failure isolation, >499 multi-batch reap in one pass, per-run budget, planned-
  status runs, fresh-`attemptedAt` skip, doc-status assertions.
- **Fixed:** `CorpusSweepDeps.finalizeRuns` inline report shape →
  `import type RunFinalizeReport`; `runsChecked`/`runFailures` now flow into the
  sweep result and log line.
- **Fixed:** test name overclaimed ordering — now asserts `['AAPL','FINALIZE_RUNS']`.
- **Fixed:** worker helper shadowed the service method name → `tryFinalizeRun`.
- **Fixed:** guide `.md` wrong collection name (`options_data_runs` →
  `options_corpus_runs`); `check(true)` no-op removed.
- **Fixed:** already-recorded path skipped the drain check — now calls
  `tryFinalizeRun` (idempotent, re-heals warn-swallowed misses).
- **Noted:** fake `batch.set` applies at set time, not commit — acceptable for
  these tests (no ordering assertions depend on commit semantics).
- **Contract baseline PASS:** `where('status','in',[≤10]).limit(n).get()` on
  runs + `items` subcollection, `batch.set/update` ≤500 ops — all valid
  Firestore patterns consistent with existing services. No new HTTP/callable
  surfaces; verify script is read-only by default, `--apply`-gated, ADC-required.

## Spec

All 4 ACs met (verified against issue #194):

1. **Fully-drained runs reach terminal status; 'failed' only if every item
   failed** — `finalizeRunIfDrained` keyed on item statuses; 'failed' iff zero
   `success`/`skipped` items. Wired into every worker terminal path + sweep.
2. **Crashed/abandoned runs reconciled, not stuck 'in_progress'** —
   `reconcileRunFinalization` on the weekday 21:00 PT sweep; stale>24h runs
   reap dead items → `permanent_failure`/`run-abandoned` then finalize.
3. **No re-dispatch side effects** — status-only writes; reaped dates re-seed
   only via the independent #220 coverage reconciler (documented heal).
4. **Unit tests + verify script** — focused tests on every new rule; prod
   census + `--apply` reconcile script with guide/README/run-all wiring.

- **Fixed (F1):** counter race could permanently mislabel all-failed runs
  'completed' → status-based verdict.
- **Fixed (F2):** reap bumped `updatedAt` → capped runs skipped every other
  pass (~48h cadence; ~5 months for the 39k-item prod zombies) → `lastReapedAt`
  written instead, loop-reap within a pass bounded by `maxReapPerRun` (5,000).
- **Fixed (F3):** calendar dryRun pilots persisted 'planned' zombies that would
  reap to a misleading 'failed' → dryRun plans are born 'completed', the
  finalize verdict maps dryRun → 'completed', and the pilot no longer passes
  `metadata` to the calendar planner (dryRun is zero-writes again, #155 AC).
- **Fixed (F4):** run doc committed before items → items-first ordering closes
  the empty-drain window.
- **Fixed (F5):** already-recorded path now runs the drain check.
- **Fixed (F6):** `runDoc.id` used instead of the `runId` field.
- **Fixed (F7/F8/F9):** doc wording, collection typo, planned-run test, cap
  tests, tautological check — all addressed.
- **Dispatch-path audit:** all 4 producers (nightly, reconcile, pilot,
  pivot-fanout) funnel through `seedCorpusItem`; the sweep covers every
  crash/mid-dispatch window. `'failure'` correctly non-terminal (retry in
  flight) — divergence from the issue's literal terminal list is documented
  in code.

## Thermo-nuclear

- **Fixed (MAJOR-1):** counter-based verdict drifted both directions
  (kill between item write and increment; duplicate task double-increment) →
  verdict computed from item statuses; counter-divergence tests added.
- **Fixed (MAJOR-2):** reaper reset its own staleness clock (`updatedAt` bump
  after every batch) → `lastReapedAt` field; per-pass reap loop to budget;
  partially-reaped runs stay stale and continue next pass.
- **Fixed (MAJOR-3):** one poison run stalled the whole backstop → per-run
  try/catch; `failed: {runId, error}[]` in the report, surfaced through the
  sweep result + warn log.
- **Fixed (MAJOR-4):** pilot execute-mode persisted `pending` items for
  GCS-covered dates (never dispatched → reaper would stamp covered dates
  `permanent_failure`) and calendar dryRun wrote zombies → pilot now persists
  only the dispatched set post-scan; `getRunDoc` guard preserves resume;
  calendar dryRun writes nothing.
- **Fixed (minors):** staleness re-read before the first reap batch; fresh-
  `attemptedAt` items skipped (paused-queue-resume edge); `enqueueTask`-throw
  path documented; `not_found` handled correctly by the verdict (contributes
  to 'failed', matching its terminal-failure meaning); coverage comment
  corrected.
- **Noted:** resurrection-after-finalize (a queued task landing post-reap
  mutates items under a terminal run) is bounded and self-healing — the sweep
  only scans non-terminal runs; counters may drift, statuses don't mislead.

## Test results

`cd functions; npx jest` — **111 suites / 1,346 tests, all green.**
`npx tsc --noEmit` — clean.
Prod dry-run census (pre-deploy): 50 non-terminal runs = 32 DRAINED +
18 STALE-DEAD + 0 LIVE, incl. two ~129-symbol pilot zombies (~39k dead items)
— the bug confirmed on real data; `--apply` deferred to post-deploy ops.

## Verdict

**PASS** — no critical or major findings remain unresolved. All majors were
fixed in-flight during this review and covered by new tests.
