**Topic:** Interpolated Option OHLC Bars
**Topic Slug:** interpolated-option-ohlc-bars
**Blueprint:** #279 (SHARED)
**Task:** #283 — OHLC interpolator + types
**QA Issue:** #321
**Domain:** HISTORICAL-OPTIONS
**Type:** UAT
**Status:** Complete
**Created:** 2026-12-01
**Last Updated:** 2026-12-01

# UAT: #283 — OHLC interpolator + types

## Acceptance scenarios

### S1 — Call interpolation matches BSM per price point

- **Steps:** `interpolateOhlc(obs, series, CALL)` with obs `{date:'2024-01-03', iv:0.2, mark:6.1}`, series from `buildAsTradedSeries`, params `{strike:100, expiration:'2024-02-03', call, r:0.05, q:0, roundingDecimals:2}`.
- **Expected:** `{open, high, low}` strings at 2dp; each equals `BSM(S_o/h/l).toFixed(2)`; `high ≥ open`, `high ≥ low`.
- **Evidence:** jest `interpolateOhlc` specs (17/17) + verify S1 checks — `open=2.54, high=6.01, low=2.03`.
- **Result:** ☒ PASS

### S2 — Put produces a valid candle (high ≥ low)

- **Steps:** same inputs, `optionType:'put'`.
- **Expected:** option-high at the underlying's LOW (`BSM(S_low)`), option-low at `S_high`; `high ≥ low`.
- **Evidence:** jest put spec + verify S2 — `high=2.61 (=BSM(99)), low=0.59 (=BSM(105))`. This is the documented correction of IMPL §3's positional map, which would emit `high < low` for every put.
- **Result:** ☒ PASS

### S3 — Null discipline (no fabricated candles)

- **Steps:** iv `null`/`0`/`-0.3`/`NaN`/absent; date absent from map; empty map; malformed expiration.
- **Expected:** `null` in every case — never throws, never fabricates a flat candle.
- **Evidence:** jest `it.each` (5 iv cases) + missing-date/empty-map/bad-expiration specs; verify S3 — all `null`.
- **Result:** ☒ PASS

### S4 — Intrinsic paths at T≤0

- **Steps:** expiration = observation date (T=0); expiration before date (negative T).
- **Expected:** intrinsic values per option type — expiration-day call → `high = max(105−100,0) = 5.00`; negative-T put → `high = max(100−99,0) = 1.00`.
- **Evidence:** jest T=0 + negative-T specs; verify S4 — `5.00` / `1.00`. Confirms the exclusive-DTE convention (`calendarDaysBetween − 1`).
- **Result:** ☒ PASS

### S5 — `interpolatorMarkCheck` for the divergence warn-log

- **Steps:** `interpolatorMarkCheck(series, CALL, '2024-01-03', 0.2)`.
- **Expected:** `BSM(S_close=104)` as a number; `null` on missing bar / degenerate iv.
- **Evidence:** jest 3 markCheck specs; verify S5 — `5.2073` matches `BSM(104)`, null paths confirmed.
- **Result:** ☒ PASS

### S6 — Regression: full suite + typecheck

- **Expected:** no regressions.
- **Evidence:** `npx jest` — **1447/1447 across 120 suites**; `npx tsc --noEmit` clean; shared/options suite 58/58.
- **Result:** ☒ PASS

## Manual UI/UX refinement pass

Not applicable — SHARED domain, no user-facing surface.

## Findings

- None. The review's two documented corrections (max/min put candle; markCheck takes `impliedVolatility` not `mark`) are pinned by S2 and S5 respectively.
- Cosmetic nit (accepted): `mark` on `OhlcObservation` is unread inside the module — it's the contract field the BE holds for the divergence comparison.

## Traceability

| IMPL/TEST criterion | Scenario |
|---|---|
| `interpolateOhlc` → `InterpolatedOhlc \| null`, 2dp strings | S1 |
| `high ≥ low` invariant (TEST "normal data") + put correctness | S1, S2 |
| `null` on iv ≤0 / missing bar / empty map | S3 |
| `T ≤ 0` → intrinsic | S4 |
| `interpolatorMarkCheck` → `BSM(S_close)` | S5 |
| Types + barrel export; no-I/O boundary | S6 |

## Verdict

**PASS** — all acceptance criteria verified; ready to ship.

## Results log

| Date | Task | Executor | Result | Notes |
|---|---|---|---|---|
| 2026-12-01 | #283 | devin | PASS | S1–S6 green; jest 17/17, verify 18/18, suite 1447/1447, tsc clean |
