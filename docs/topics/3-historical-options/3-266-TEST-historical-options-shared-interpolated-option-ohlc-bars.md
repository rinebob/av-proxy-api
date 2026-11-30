**Topic:** Interpolated Option OHLC Bars  
**Topic Slug:** interpolated-option-ohlc-bars  
**Issue:** #266  
**Topic Parent:** #3  
**Domain:** HISTORICAL-OPTIONS  
**Type:** Test Plan  
**Status:** Draft  
**Created:** 2026-11-26  
**Last Updated:** 2026-11-26  

# Test Plan: Interpolated OHLC — SHARED

Pure-function tests only — no I/O seams exist in these modules. Test location: `functions/tests/shared/options/` (prior art: `options-delta-picks.test.ts`, `symbol-metrics.types.test.ts`).

## E2E User Journeys

- N/A for SHARED — covered by the BE test plan's handler-level journey (shared modules are verified through it end to end).

## Integration Tests

- N/A — shared modules have no external seams by design (that's the point of placing them in `shared/`).

## Unit Tests

### `black-scholes.utils.ts`

- **Expected use:** known BSM call price — e.g. `S=100, K=100, T=1, r=0.05, q=0, σ=0.2` → call ≈ `10.45` (standard textbook value, 2dp tolerance); put for same inputs ≈ `5.57` (put-call parity cross-check)
- **Dividend yield:** same inputs with `q=0.03` → call price *lower* than `q=0` case (monotonic direction check)
- **Edge:** `T ≤ 0` → `max(S−K,0)` call / `max(K−S,0)` put — no NaN, no negative
- **Edge:** deep OTM / tiny σ → output `≥ 0`, never negative
- **Edge:** `S=0` → call `0`, put = `K·e^(−rT)` discounted intrinsic
- **Failure:** `normalCdf` accuracy — `N(0)=0.5`, `N(±3)` ≈ `0.9987/0.0013` within 1e-3

### `as-traded-price.utils.ts`

- **Expected use:** single split mid-series — bars before split reconstructed to as-traded scale; bars after unchanged; factor = coefficient
- **Multiple splits:** two split events → cumulative product applied correctly per date band
- **No splits:** `sc` absent or `1` on all bars → output equals input (identity)
- **Edge:** split on first/last bar of series; non-`1` `sc` on the newest bar
- **Convention pin:** multiply-vs-divide verified against a known TQQQ split date (test encodes whichever direction is confirmed correct in prod data)

### `ohlc-interpolator.ts`

- **Expected use:** observation + as-traded map + params → `{open, high, low}` strings at 2dp; `high ≥ open`, `high ≥ low` on normal data
- **Failure (missing iv):** `iv` absent/`0`/`""` → `null` — no fabricated flat candle
- **Failure (missing underlying):** date not in map → `null`
- **Edge:** `T ≤ 0` (expiration-day observation) → intrinsic values per option type
- **Edge:** `markCheck` — `BSM(S_close)` returns a number usable for divergence comparison

## Test Seams

- **Highest seam:** the pure function call — these modules have nothing above them worth mocking; the BE handler-level test covers them integrated
- **Lower seams:** N/A — already at the lowest seam

## Existing Test Coverage

- `functions/tests/shared/options/` — `options-delta-picks.test.ts`, `symbol-metrics.types.test.ts` set the style (pure data in → assertions out)
- `functions/tests/shared/zigzag/` — additional pure-function prior art
- Gap filled: BSM math, split reconstruction, interpolation decisions — none previously existed

## Edge Cases

- Empty series map → `null` on every observation (never throws)
- `expiration` before `date` (negative T) → intrinsic path
- Malformed/missing `splitCoefficient` → treated as `1`
- Extreme inputs (S=0, σ near 0, T huge) → clamped, finite outputs
