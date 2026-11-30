**Topic:** Interpolated Option OHLC Bars  
**Topic Slug:** interpolated-option-ohlc-bars  
**Issue:** #266  
**Topic Parent:** #3  
**Domain:** HISTORICAL-OPTIONS  
**Type:** Implementation Plan  
**Status:** Draft  
**Created:** 2026-11-26  
**Last Updated:** 2026-11-26  

# Implementation Plan: Interpolated OHLC — SHARED

Pure, stateless modules in `shared/options/`. No I/O, no firebase-admin — all inputs are plain data, all outputs plain values. Matches the `contract-length.utils.ts` precedent (pure domain functions shared across functions and future consumers).

PRD: `3-4-PRD-historical-options-interpolated-option-ohlc-bars.md` · Decision record: `3-4-ADR-0003-...md` (compute-at-read supersedes ADR 0001).

## Modules

### 1. `black-scholes.utils.ts` (new)

Standard Black-Scholes-Merton with continuous dividend yield — pure functions only.

- `blackScholesMerton(input: BsmInput): number` — `BsmInput = { underlyingPrice, strike, timeToExpiryYears, riskFreeRate, dividendYield, impliedVolatility, optionType: 'call' | 'put' }`
- `d1 = [ln(S/K) + (r − q + σ²/2)T] / (σ√T)` · `d2 = d1 − σ√T`
- `Call = S·e^(−qT)·N(d1) − K·e^(−rT)·N(d2)` · `Put = K·e^(−rT)·N(−d2) − S·e^(−qT)·N(−d1)`
- `normalCdf(x)`: erf-based approximation (Abramowitz–Stegun or equivalent — adequate precision for 2dp output)
- Edge cases per ADR 0001/PRD: `T ≤ 0` → intrinsic `max(S−K,0)` / `max(K−S,0)`; output clamped `≥ 0`; `σ ≤ 0` handled by caller (interpolator declines to run), not by this util
- Rounding is **not** this module's concern — interpolator owns output formatting

### 2. `as-traded-price.utils.ts` (new)

Reconstructs as-traded underlying prices from split-adjusted bars so `S` and `K` share a scale on contracts spanning splits.

- Input shape `UnderlyingBar = { date, open, high, low, close, splitCoefficient? }` — deliberately structural, matches `DailyAdjustedBar` field names so either type feeds it
- `buildAsTradedSeries(bars: UnderlyingBar[]): Map<string, AsTradedBar>` — returns date-keyed map of `{o, h, l, c}` in as-traded terms
- Algorithm: iterate newest→oldest accumulating `cumulativeFactor *= (bar.splitCoefficient ?? 1)`; each bar's factor = product of coefficients for all splits **after** its date; `asTraded = adjusted / cumulativeFactor`
- **Verify in implementation:** multiply-vs-divide convention depends on how `sc` is recorded in `sa-time-series` — confirm against a known TQQQ split date in prod data before finalizing (unit test pins whichever is correct)
- Bars with `splitCoefficient` undefined/`1` contribute nothing (factor unchanged)

### 3. `ohlc-interpolator.ts` (new)

Orchestrates one observation → `{open, high, low} | null`. `null` = "not interpolable" (fields absent in response).

- `interpolateOhlc(observation, asTradedSeries, params): InterpolatedOhlc | null`
  - `observation`: `{ date, impliedVolatility, mark }` (numbers already parsed from storage strings)
  - `params`: `{ strike, expiration, optionType, riskFreeRate, dividendYield, roundingDecimals }`
- Returns `null` when: `iv` missing/≤0, or no underlying bar for `date`
- Otherwise: `o = BSM(S_open,…)`, `h = BSM(S_high,…)`, `l = BSM(S_low,…)`, each formatted to `roundingDecimals` as **string** (matches existing response fields)
- `T` = calendar days (`date` → `expiration`) / 365
- Companion `interpolatorMarkCheck(asTradedSeries, params, date, mark)` → `number` — `BSM(S_close,…)` for the divergence warn-log (BE side decides threshold)

### 4. Types + barrel

- `InterpolatedOhlc = { open: string; high: string; low: string }`
- Export new modules through `shared/options/index.ts` (or the established barrel path)

## Reused (no changes)

- `classifyContractLength`, `calendarDaysBetween` — `shared/options/contract-length.utils.ts` already provides both; BE computes envelope `contractLength` from `fileFirstDate` + `expiration`

## Boundaries

- No Firestore, GCS, firebase-admin, or env access anywhere in these modules — that keeps them unit-testable and reusable (spread endpoints, future admin UI preview)
- `dividendYield` arrives resolved — the config/warn lives BE-side
