**Topic:** Interpolated Option OHLC Bars  
**Topic Slug:** interpolated-option-ohlc-bars  
**Issue:** #266  
**Topic Parent:** #3  
**Domain:** HISTORICAL-OPTIONS  
**Type:** Implementation Plan  
**Status:** Draft  
**Created:** 2026-11-26  
**Last Updated:** 2026-11-26  

# Implementation Plan: Interpolated OHLC — BE

Functions-side work: config, the underlying-reader service, and wiring into `partnerHistoricalOptionsContractV2`. PRD: `3-4-PRD-historical-options-interpolated-option-ohlc-bars.md` · ADR 0003.

## Cross-topic dependency (sequence first)

- **CHORE task under Topic #102:** promote `DailyAdjustedReader` from `functions/src/v2/swing-set/services/` to `functions/src/v2/common/` and update its ~5 import sites (`corpus-seed.task.ts`, `pick-materialize.task.ts`, `backfill-swing-sets.http.ts`, `generate-swing-sets.task.ts`, `sweep-swing-sets.scheduler.ts`). It already returns `splitCoefficient` per bar — required by shared reconstruction. Our import path depends on where the file lands; do the promotion before or alongside the reader service task.

## Modules

### 1. `services/ohlc-interpolation.config.ts` (new)

- `riskFreeRate: 0.04`
- `dividendYields: { QQQ: 0.005, TQQQ: 0.0 }` + `defaultDividendYield: 0.0` — unmapped symbols warn-log once per request
- `roundingDecimals: 2`
- `markDivergenceWarnRatio` — warn-log threshold for `|BSM(S_close) − mark|` (start ~0.10; tunable constant)
- `underlyingRetryAttempts: 1` — transient-error retries before degrade

### 2. `services/underlying-ohlc.service.ts` (new)

- `getUnderlyingSeries(symbol): Promise<Map<date, AsTradedBar>>` — injectable dep on the handler
- Reads year-sharded `sa-time-series` via `DailyAdjustedReader` (post-promotion `common/` import); converts to as-traded via shared `buildAsTradedSeries`
- Fetch all year shards covering the contract's life — simplest correct scope; range optimization is a later refinement
- **No cache in v1.** Leave a comment marking the seam — `Map<symbol, entry>` + TTL is a ~10-line add if profiling justifies it
- Retry once on transient errors (`UNAVAILABLE`, `DEADLINE_EXCEEDED`, `ETIMEDOUT`, `ECONNRESET`, `EPIPE`) — classify per the `isCorpusSeedRetryable` precedent; non-transient fails immediately; persistent failure **throws** (handler degrades)

### 3. `services/time-series-contract.utils.ts` (modify)

- `TimeSeriesApiObservation` gains optional `open?`, `high?`, `low?` (strings, 2dp) — additive only; `toApiObservation` untouched (fields attached post-mapping by the interpolator pass)

### 4. `partner/historical-options-contract-partner.ts` (modify)

- `PartnerHistoricalOptionsContractDependencies` gains `getUnderlyingSeries?: (symbol: string) => Promise<Map<string, AsTradedBar>>` — same injection pattern as `isOptionsEnabled`
- After the existing series loop (which already yields `fileFirstDate`, `metadata.expiration/type/strike`, and in-range records):
  1. Resolve `dividendYield` from config (+ warn log if unmapped)
  2. Fetch underlying series — on persistent failure after retry: `logger.error`, return series with all `open`/`high`/`low` absent, envelope fields still emitted (degrade, never hard-fail)
  3. Per in-range observation: `interpolateOhlc(...)` → attach `open`/`high`/`low` only when non-null; run `interpolatorMarkCheck` and warn-log when `|BSM(S_close) − mark| > markDivergenceWarnRatio` (cap at first ~5 offenders + aggregate count — avoid 500-line log floods)
- Envelope additions (unconditional on success):
  - `ohlcMethod: "interpolated"`
  - `ohlcDisclaimer: "Open, high, and low values are Black-Scholes interpolated from underlying OHLC and contract IV, not observed market quotes."`
  - `contractLength` via `classifyContractLength(calendarDaysBetween(fileFirstDate, metadata.expiration))`
- Auth, `optionsEnabled` gate, 404, `startDate`/`endDate` slicing, 413 size cap — all byte-identical

### 5. Verify script (verification config)

- `functions/scripts/verify/` — one committed script hitting the **prod** endpoint: asserts envelope fields present, samples observations for `open`/`high`/`low` sanity (`low ≤ high`, non-negative, BSM(close)≈mark), and confirms absent-field behavior on a non-interpolable observation. Documented per the scriptsDir README convention. Not wired into npm test/CI.

## Boundaries

- No GCS writes, no JSONL schema change, no builder/append changes — additive response computation only
- Storage record → numbers parsing stays inside the interpolator boundary (shared util takes parsed numbers)
- `mark` remains close; no `close` field added
