**Topic:** Interpolated Option OHLC Bars  
**Topic Slug:** interpolated-option-ohlc-bars  
**Issue:** #266  
**Topic Parent:** #3  
**Domain:** HISTORICAL-OPTIONS  
**Type:** Test Plan  
**Status:** Draft  
**Created:** 2026-11-26  
**Last Updated:** 2026-11-26  

# Test Plan: Interpolated OHLC — BE

## E2E User Journeys

- **Journey 1 — candle-ready response:** partner fetches a QQQ contract series → `ok:true` + envelope `ohlcMethod`/`ohlcDisclaimer`/`contractLength` + `open`/`high`/`low` on interpolable observations + `mark` unchanged as close
- **Journey 2 — non-interpolable day:** observation missing IV → that observation lacks `open`/`high`/`low`; siblings unaffected; envelope fields still present
- **Journey 3 — degraded fetch:** underlying read fails after retry → `ok:true` + full series + all O/H/L absent + envelope fields present (never a 5xx caused by the new dependency)
- **Verify script journey:** committed script hits the **prod** endpoint and asserts all of the above on real data (per verification config — `functions/scripts/verify/`)

## Integration Tests

**Highest seam — `partnerHistoricalOptionsContractHandler` with injected deps** (prior art: `functions/tests/v2/partner/historical-options-contract-partner.test.ts`). Mock: `authenticateRequest`, `getGcs` (JSONL lines + metadata), `isOptionsEnabled`, new `getUnderlyingSeries`.

- Envelope: `ohlcMethod="interpolated"`, `ohlcDisclaimer` string, `contractLength` correct bucket — unconditional on success
- Per-observation: `open`/`high`/`low` present exactly when interpolable; absent otherwise
- `startDate`/`endDate` slicing → interpolation applied to the returned subset only
- Underlying failure after retry → `ok:true`, fields absent, error logged, response otherwise identical
- **Byte-identical guarantees:** auth 401/403, `optionsEnabled` 400, missing-file 404, invalid dates 400, 413 cap — all unchanged

## Unit Tests

- **`underlying-ohlc.service.ts`** — transient error → 1 retry then success; transient ×2 → throws; non-transient → throws immediately (no wasted retry); reader output → as-traded map shape
- **`ohlc-interpolation.config.ts`** — mapped symbol yields configured `q`; unmapped symbol → `defaultDividendYield` (warn behavior verified at handler seam)
- **`time-series-contract.utils.ts`** — `TimeSeriesApiObservation` accepts optional `open`/`high`/`low`; existing mappings untouched
- **Divergence warn** — `|BSM(S_close) − mark|` above threshold → warn log with contract + date; capped volume, not 500 lines

## Test Seams

- **Highest seam:** handler + injected deps — one seam covers response contract, degrade, auth, slicing
- **Lower seams:** reader service (retry classification), interpolator via shared tests

## Existing Test Coverage

- `functions/tests/v2/partner/historical-options-contract-partner.test.ts` — handler injection pattern, auth/gate/404 cases already covered; new tests extend this file or a sibling
- `isCorpusSeedRetryable` precedent — retryable-error classification style to mirror
- Gap filled: nothing tests interpolated output today (feature didn't exist)

## Edge Cases

- Empty series (all lines filtered by range) → envelope fields still emitted, `contractLength` still computed from file metadata
- `fileFirstDate` undefined (empty file) → `contractLength` fallback behavior defined (omit or `'—'` per classifier contract — pin in impl)
- Series larger than response cap → 413 path unchanged (interpolation runs before size check; confirm no perf cliff — ~500 BSM evals is trivial)
- Symbol present in `optionsEnabled` but missing `sa-time-series` entirely → degrade path (fields absent, not 500)
- `q` unmapped symbol → warn once per request, interpolation still runs with `q=0`
