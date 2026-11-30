**Topic:** Interpolated Option OHLC Bars  
**Topic Slug:** interpolated-option-ohlc-bars  
**Issue:** #279  
**Topic Parent:** #3  
**Task:** #282  
**Domain:** HISTORICAL-OPTIONS  
**Type:** Code Review  
**Status:** Complete  
**Created:** 2026-11-30  
**Last Updated:** 2026-11-30  

# Code Review — Task #282: As-traded series reconstructor

## Verdict: PASS

## Scope

- `shared/options/as-traded-price.utils.ts` (new, 60 lines)
- `shared/options/index.ts` (+1 barrel export)
- `functions/tests/shared/options/as-traded-price.utils.test.ts` (new, 89 lines)
- `functions/scripts/verify/historical-options-282-as-traded.ts` + `.md` (new)
- `functions/scripts/verify/README.md` (index row + topic order)

## Standards axis

No findings. Single-purpose pure module matching shared/options conventions.
`UnderlyingBar` is deliberately structural — field names match
`DailyAdjustedBar` so the reader's output feeds it directly without a
shared-type dependency (documented in JSDoc). No duplication: the existing
`adjustHistoryForBackfill` in functions/ performs the *opposite* direction
(adjusted ← raw) and is correctly not reused. Tests at the pure-function
seam with prod-pinned literals (38.17 → 76.34), no type erasure, no
no-assert tests.

## Spec axis

All acceptance criteria met, none deferred:

- `buildAsTradedSeries` → date-keyed `Map<date, {o,h,l,c}>` — ✓
- Cumulative `sc` product, newest→oldest; split bar's own `sc` excluded — ✓
- **Convention empirically pinned against prod** — TQQQ `sc=2` on
  2022-01-13 (2:1 split); adjusted 38.17 → as-traded 76.34 = multiply — ✓
  (verified via real prod shard read, not just inferred)
- Identity on no-splits; multi-split cumulative bands; unsorted input;
  missing/`sc=1` no-op — ✓
- Malformed `sc` treated as `1` — ✓ (see fixed finding)

## Thermo-nuclear axis

One minor finding (fixed during review):

- **Minor → fixed** — `sc <= 0`/`NaN` was unguarded: a malformed coefficient
  would silently zero or corrupt every older bar. Guard added
  (`sc > 0 && Number.isFinite(sc)` → else treated as `1`) plus a test
  covering `0`, negative, and `NaN` — matches the TEST plan's
  "malformed → treated as 1" criterion.

Otherwise clean: backwards accumulation is the minimal correct structure;
empty input returns an empty map (trivially correct); float accumulation
error is negligible at display precision.

## Test results

- Task tests: 6/6 pass
- Full suite: **114/114 suites, 1373/1373 tests — all pass**
- `tsc --noEmit`: clean
- Verification script `historical-options-282-as-traded.ts` — **real prod
  TQQQ 2022 shard read**: 5/5 PASS (251 bars, sc=2 confirmed, 76.34
  reconstruction, split-day/post-split unchanged). Not in run-all (needs
  `GCLOUD_PROJECT` + ADC); documented in guide + index.

## Pass sequence

- First pass complete — Standards: no findings; Spec: all criteria met; Thermo-nuclear: 1 minor (sc<=0 unguarded — fixed during review with guard + test)
- Second pass complete — full suite 1373/1373, union coverage over all 5 files, every error path re-examined; fix verified green (6/6); no further findings
- Convergence: PASS — no critical/major findings; the one minor was resolved in place
