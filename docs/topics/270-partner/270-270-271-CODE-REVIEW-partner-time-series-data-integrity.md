**Topic:** Time-series data integrity  
**Topic Slug:** time-series-data-integrity  
**Issue:** #270  
**Topic Parent:** #270  
**Task:** #271  
**Domain:** PARTNER  
**Type:** CODE-REVIEW  
**Status:** Complete  
**Created:** 2026-11-28  
**Last Updated:** 2026-11-28  

# Code Review — Task #271: W/M merge writers re-apply split adjustments every compact run

## Pass sequence

```text
First pass complete — 3 axes produced: 2 majors (weekly same-week overwrite wipes a retained sc marker before the split check; monthly window-rewrite dead `existing` lookup), 1 architectural major (triplicated ~56-line split block), plus minors (daily remediator leaves appliedSplits write-only; `sc != null` admits sc:1; boundary dates lacked t-fallback; test mock live-refs; verify-script teardown gap) and nits
Second pass complete — all majors/minors fixed and re-verified; 2 new marker-preservation tests added; 298/298 tests green; 3 prod verify scripts re-run green; remaining items are deferred scope questions, not defects in this change
Convergence: PASS — every critical/major finding resolved; residual items are pre-existing scope limits flagged for repair tasks
```

## Verdict: PASS

All critical and major findings resolved. Deferred items are pre-existing
scope limits of the merge writer (unchanged by this diff), flagged to the
user as scope questions for the repair work under Topic #270.

## Summary of axes

### Standards axis
No critical findings. One structural finding shared with Thermo: the ~56-line
split-application block was verbatim-duplicated across `av-weekly-bar.writer.ts`
and `av-monthly-bar.writer.ts` — **fixed** by extracting
`applyPendingSplitsToStoredBars` + `barDateOf` into `logic/split-math.ts`.
Minors (verify-script parent-doc teardown, `Timestamp.now()` vs `new Date()`,
missing auth prerequisites in headers) fixed. Nits (stale test header,
`Partial<any>`, `?? []` masking, stray `avFH` debug log) fixed.

### Spec axis
Task spec = Task #271 body (triage BUG; no PRD). Findings:
- **F1 (major, fixed):** weekly same-week overwrite replaced the marker-bearing
  tip bar before the split check — retained `sc` destroyed, split re-applied
  once on every prod doc in that shape before `appliedSplits` could stamp it.
  Now carries `lastFs.sc` onto the replacement bar in the same-week branch only.
- **F2 (major, fixed):** monthly monthKey-delete ran before the `existing`
  lookup, making it dead code — same marker-wipe class on the rewritten tip.
  Now captures the displaced same-month bar inside the delete loop.
- **F3 (deferred — scope question):** a newly-arriving split applies only
  within the shard the merge touches; prior-year W/M shards stay unadjusted
  until backfill/reseed. Pre-existing behavior, identical in the old code;
  repair scope under Topic #270, not this fix. Documented in code comments.
- **F4 (deferred — same scope):** prior-year rollover write doesn't run the
  split block (merge-write preserves an existing `appliedSplits` field; a
  freshly-created rollover doc would lack it — acceptable until backfill).
- **F6 (minor, fixed):** `sc != null` treated `sc: 1` as a marker — tightened
  to `sc != null && sc !== 1`.
- Coverage gap closed: added tests for the marker-on-rewritten-bar scenario
  (weekly + monthly).

### Thermo-nuclear axis
- **F1 (major, fixed):** duplication → shared helper in `split-math.ts`.
- **F2 (deferred):** cross-shard application limit (same as Spec F3).
- **F3 (minor, fixed):** `appliedSplits` on daily shards was write-only —
  `split-remediator.task.ts` now stamps `FieldValue.arrayUnion(splitDate)`
  in its `batch.set`, keeping daily provenance honest.
- **F4 (minor, fixed):** marker predicate `sc !== 1` tightening.
- **F5 (nit, fixed):** boundary dates now derive via `barDateOf` (d-string,
  t-fallback) matching the writers' own tip-date discipline.

## Test results

- `npx jest tests/v2/alpha-vantage` — **298/298 green** (10 in the new
  `av-wm-merge-splits.test.ts`, including 2 added this round for
  marker-preservation on rewritten bars).
- `npx tsc --noEmit` — clean.
- Prod verification (probe symbol `VERIFY-271`, self-cleaning, all PASS):
  `av-data-271-weekly-merge.ts`, `av-data-271-monthly-merge.ts`,
  `av-data-271-backfill-seed.ts` — re-run after the refactor.

## Findings by severity

| Severity | Count | Disposition |
|---|---|---|
| Critical | 0 | — |
| Major | 3 | All fixed (Spec F1, Spec F2, Thermo F1) |
| Minor | 5 | All fixed (F3 remediator, F4 sc!==1, F5 barDateOf, verify-script teardown/Timestamp, test mock fidelity) |
| Nit | ~6 | Fixed (types, `?? []`, header comment, stray log, casts) |
| Deferred | 2 | Spec F3/F4 + Thermo F2 — cross-shard scope limit, pre-existing; flagged |

## Deferred scope questions (for user / repair tasks)

1. **Cross-shard new-split application:** when splitHistory gains a split, only
   the merged year shard (weekly) / tip window (monthly) is divided; prior-year
   shards keep stale values until the next backfill or reseed. Identical in the
   pre-fix code — out of scope for "stop re-applying". Repair tasks under
   Topic #270 reseed anyway, which corrects them.
2. **Two splits in one weekly period** can't be distinguished by marker
   presence — essentially impossible in practice; noted limitation.
