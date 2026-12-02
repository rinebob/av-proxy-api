**Topic:** Interpolated Option OHLC Bars
**Topic Slug:** interpolated-option-ohlc-bars
**Blueprint:** #279 (SHARED)
**Task:** #283 — OHLC interpolator + types
**Domain:** HISTORICAL-OPTIONS
**Type:** Code Review
**Verdict:** PASS
**Created:** 2026-12-01

# Code Review: #283 — OHLC interpolator + types

## Scope (7 files)

- `shared/options/ohlc-interpolator.ts` (new, 131 lines)
- `shared/options/index.ts` (+1 barrel line)
- `functions/tests/shared/options/ohlc-interpolator.test.ts` (new, 17 tests)
- `functions/scripts/verify/historical-options-283-ohlc-interpolator.{ts,md}` (new)
- `functions/scripts/verify/run-all.ts` (+1 registered script)
- `functions/scripts/verify/README.md` (+index row, +topic-order line)

## Axis 1 — Standards

Pure single-purpose module matching the #281/#282 conventions: module doc
header, JSDoc on all exported symbols, structural types, zero I/O (no
Firestore/GCS/env — IMPL boundary honored). Reuses `blackScholesMerton`,
`AsTradedBar`, and `calendarDaysBetween` rather than duplicating. Barrel
append. Tests at the pure-function seam; verify script is read-only
computed checks through the compiled `@shared` barrel, run-all eligible.

**Findings: none.**

## Axis 2 — Spec (IMPL §3 + TEST)

| Criterion | Status |
|---|---|
| `interpolateOhlc(observation, series, params)` → `InterpolatedOhlc \| null` | ✅ |
| observation `{date, impliedVolatility, mark}`; params `{strike, expiration, optionType, riskFreeRate, dividendYield, roundingDecimals}` | ✅ |
| `null` on iv missing/≤0 or missing bar (+malformed expiration) | ✅ |
| `o/h/l` = BSM at each underlying point, string at `roundingDecimals` | ✅ |
| `T` = calendar days / 365; `T≤0` → intrinsic | ✅ (exclusive DTE) |
| `interpolatorMarkCheck` → `BSM(S_close)` for divergence warn-log | ✅ |
| `InterpolatedOhlc` type + barrel export | ✅ |
| TEST cases: call candle ordering, missing iv, missing bar, empty map, expiration-day, markCheck number | ✅ all pinned |

**Documented deviations from the IMPL text (both corrections, not violations):**

1. **max/min candle.** IMPL's literal `h=BSM(S_high), l=BSM(S_low)` produces
   `high < low` for every put (put price is anti-monotone in S — the
   option-high sits at the underlying's LOW). Implementation takes
   `max`/`min` of the two modeled extremes: identical output for calls,
   valid candles for puts. Pinned by a dedicated put test.
2. **`interpolatorMarkCheck` signature.** IMPL listed `mark` as the last
   arg, but BSM requires iv, not the observed mark. Implemented as
   `(asTradedSeries, params, date, impliedVolatility) → number | null`;
   the caller compares the result to `mark`. `mark` remains on
   `OhlcObservation` per spec.

**Findings: none beyond the two documented corrections.**

## Axis 3 — Thermo-nuclear

- Clean composition over the two shipped utils; no over-engineering.
- `iv` guard `!(iv > 0)` covers `null`/`undefined`/`0`/negative/`NaN` (and a
  stray `""` if a caller violates the type) in one clause.
- `formatPrice` clamps a malformed `roundingDecimals` to 2 rather than
  throwing — consistent with the decline-to-run philosophy.

**Minor (non-blocking):**

- `mark` on `OhlcObservation` is unread inside the module — it documents
  the parsed observation contract the BE holds; `markCheck` takes iv
  separately (slight asymmetry vs taking the whole observation). Cosmetic.

## Test results

- Task suite: 17/17 · Full suite: **1447/1447 across 120 suites** · `tsc --noEmit` clean · Verify script **18/18** through the compiled barrel

## Pass sequence

```text
First pass complete — Standards: no findings; Spec: all criteria met with 2 documented corrections; Thermo-nuclear: 1 cosmetic nit
Second pass complete — union coverage over all 7 files, every null/error path re-examined, full suite green; no further findings
Convergence: PASS — no critical/major findings; the two deviations are documented corrections of the blueprint text
```

## Verdict: **PASS**
