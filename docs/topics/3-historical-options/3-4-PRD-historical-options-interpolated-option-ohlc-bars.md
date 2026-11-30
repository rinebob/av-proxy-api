**Topic:** Interpolated Option OHLC Bars  
**Topic Slug:** interpolated-option-ohlc-bars  
**Issue:** #4  
**Topic Parent:** #3  
**Domain:** HISTORICAL-OPTIONS  
**Type:** PRD  
**Status:** Approved  
**Created:** 2026-11-04  
**Last Updated:** 2026-11-04  

# PRD: Interpolated Option OHLC Bars

## Problem Statement

Partner callers (RS) rendering candlestick charts for option contracts receive only a mark (mid-market) price per daily observation from `partnerHistoricalOptionsContractV2`. Alpha Vantage's `HISTORICAL_OPTIONS` endpoint does not provide observed open/high/low for individual contracts, so candlesticks cannot be rendered from the API response alone.

Producing O/H/L client-side would require every partner caller to have: underlying daily OHLC data, a Black-Scholes implementation, per-contract metadata (strike, expiration, type), and risk-free rate / dividend yield assumptions. That duplicates logic across partner callers and demands data they may not have.

## Solution

The partner time-series endpoint computes interpolated open, high, and low values **at request time** and returns them alongside the existing observation fields. For each observation, the underlying's daily open, high, and low prices are run through the Black-Scholes-Merton model alongside the contract's stored implied volatility, strike, time-to-expiration, risk-free rate, and dividend yield. The observed mark remains the close.

No stored data changes: the JSONL files, GCS metadata, builder, and append paths are untouched. Because values are computed at read time, the API response declares `ohlcMethod: "interpolated"` and a human-readable `ohlcDisclaimer` on **every** response — the theoretical nature of the values is never ambiguous.

A Mermaid view of the flow:

```mermaid
flowchart LR
    RS[Partner caller<br/>RS charting] -->|GET contractID| API[partnerHistoricalOptionsContractV2]
    API -->|read JSONL| GCS[(av-options-time-series-bucket<br/>time-series/v1/SYMBOL/CONTRACT_ID.jsonl)]
    API -->|underlying daily OHLC<br/>year-sharded| FS[(sa-time-series<br/>Firestore)]
    API --> INT[BSM interpolator<br/>open/high/low per obs]
    FS --> INT
    GCS --> INT
    INT --> API
    API -->|series + ohlcMethod +<br/>ohlcDisclaimer + contractLength| RS
```

## User Stories

1. As a partner caller, I want `open`, `high`, and `low` on every interpolable observation in the contract series, so that I can render candlestick charts directly from the API response.
   - *Verify:* response observations carry `open`/`high`/`low` equal to `BSM(underlying_{o,h,l}, K, T, r, q, σ, type)` for that date, rounded to 2 decimals.
2. As a partner caller, I want the observed `mark` preserved as the candle close, so that interpolated values are anchored to real market data.
   - *Verify:* `mark` is unchanged on every observation; no separate `close` field is introduced.
3. As a partner caller, I want the response envelope to always declare `ohlcMethod` and `ohlcDisclaimer`, so that I can never mistake interpolated values for observed market quotes.
   - *Verify:* `ohlcMethod: "interpolated"` and the disclaimer string appear on every successful response, unconditionally.
4. As a partner caller, I want `open`/`high`/`low` absent — not fabricated — on observations where interpolation was impossible, so that a missing field honestly signals "not interpolable" rather than disguising a fallback as a flat candle.
   - *Verify:* observations lacking stored IV or an underlying bar for that date have no `open`/`high`/`low` keys; sibling observations are unaffected.
5. As a partner caller, I want `contractLength` (e.g. `"2yr"`) in the envelope, so that the response is self-describing without a second API call.
   - *Verify:* envelope `contractLength` matches the shared classifier output for the contract's `firstObserved`→`expiration` span.
6. As a partner caller, I want interpolated values for contracts whose life spans a stock split to be computed in as-traded terms, so that pre-split candles are accurate for what was occurring at the time.
   - *Verify:* for a pre-split TQQQ contract, `BSM(S_as-traded) ≈ mark` on sampled observations (within a few cents).
7. As a partner caller, I want expiration-day observations priced at intrinsic value, so that candles on the final day aren't distorted by a degenerate model input.
   - *Verify:* when `T ≤ 0`, `open`/`high`/`low` equal `max(S−K, 0)` (calls) / `max(K−S, 0)` (puts) per underlying price.
8. As a partner caller, I want all existing response fields and behaviors unchanged, so that my integration doesn't break.
   - *Verify:* identical request pre/post-change differs only by the new additive fields (`open`/`high`/`low`, `ohlcMethod`, `ohlcDisclaimer`, `contractLength`).
9. As a partner caller, I want `startDate`/`endDate` filtering to work exactly as before with interpolation applied to the returned subset, so that ranged queries stay cheap.
   - *Verify:* a ranged response interpolates only the returned observations and returns correct values.
10. As a partner caller, I want interpolated OHLC for any options-enabled symbol, so that the feature isn't limited to the original QQQ/TQQQ pilot set.
    - *Verify:* a contract series for a non-QQQ/TQQQ enabled symbol returns interpolated values.
11. As the service operator, I want the underlying series fetched once per request — not per observation — and cached across warm invocations, so that endpoint latency stays within the existing budget.
    - *Verify:* a single request performs at most one read per required year-shard; p95 latency stays within the function's 30s timeout at the maximum response size.
12. As the service operator, I want a warning logged when the model's close-price reconstruction diverges materially from the observed mark, so that data drift (missing splits, bad IV) is detectable.
    - *Verify:* an observation where `|BSM(S_close) − mark|` exceeds the configured threshold produces a warn log with contract ID and date; the response is unaffected.
13. As an unauthorized or forbidden caller, I want existing auth and options-enabled gate behavior unchanged, so that the feature enlarges no access.
    - *Verify:* 401/403 and symbol-not-enabled responses are byte-identical to current behavior.

## Implementation Decisions

- **Compute at read, not at rest.** Interpolated O/H/L are computed inside the partner contract-series handler per request. **This supersedes ADR 0001** (which specified storing `io`/`ih`/`il` in the JSONL files); a new ADR records the pivot. No file rewrites, no enrichment pass, no Cloud Tasks queue, no builder/append changes.
- **Scope: all `optionsEnabled` symbols.** The mechanism is symbol-agnostic; the dynamic enabled gate is the only symbol check.
- **Underlying source:** year-sharded `sa-time-series` docs (`symbol-data/{SYMBOL}/sa-time-series/av-daily-adjusted/years/{YEAR}`), read once per request for the years covering the response range, held as a date-keyed map; interim bars (`barStatus ≠ 1`) and bars missing h/l/c are excluded. Reuses the existing `DailyAdjustedReader` semantics (including its `readDate` path for narrow ranges). A per-warm-instance cache avoids refetching on repeat calls.
- **Split reconstruction:** `sa-time-series` is split-adjusted but contract strikes and marks are as-traded. Per observation date, the as-traded underlying price is reconstructed by removing the cumulative product of per-bar split coefficients (`sc`) for all splits after that date. This keeps `S` and `K` in the same scale.
- **BSM-Merton parameters (v1):** `r = 0.04` constant; `q` per-symbol map `{ QQQ: 0.005, TQQQ: 0.0 }` with **default 0** and a warn log for unmapped symbols; `T` = calendar days/365; `T ≤ 0` → intrinsic value; outputs clamped ≥ 0; rounded to 2 decimals, returned as strings consistent with existing fields.
- **Response contract (additive only):**
  - Per-observation `open`/`high`/`low`: present only when BSM ran (stored IV + underlying bar both available); absent otherwise — absence is the "not interpolable" signal.
  - Envelope `ohlcMethod: "interpolated"`, `ohlcDisclaimer`: always present on success.
  - Envelope `contractLength`: always present; computed at read via the existing shared `classifyContractLength` (from `firstObserved` + `expiration` already in GCS metadata) — no storage.
- **Enrichment verification becomes a sanity log:** `|BSM(S_close) − mark|` beyond a configured threshold logs a warn (contract ID + date) without affecting the response.
- **Dependency injection:** the handler's existing `PartnerHistoricalOptionsContractDependencies` gains one injectable dependency for the underlying-series read — consistent with the established test pattern.
- **`contractLength` bucketing and catalog filtering already exist** in the contract catalog (`contractLengthBucket` on `ts-contracts` docs, filterable via the partner catalog endpoint) — the shared classifier is reused, not reimplemented.

## Testing Decisions

- A good test asserts **external behavior only** — formula outputs, response shape, field presence/absence — never implementation details.
- **Highest seam:** the partner handler with injected dependencies (mocked GCS adapter, options-enabled gate, and the new underlying-series dependency), matching prior art in `functions/tests/v2/partner/historical-options-contract-partner.test.ts`. Verifies envelope fields, conditional `open`/`high`/`low`, auth/gate passthrough, and ranged-query behavior end to end.
- **Lower seams (pure unit tests):** BSM-Merton util (call/put pricing, intrinsic at T≤0, non-negative clamp, rounding); split-factor reconstruction (cumulative `sc` products per date); the interpolator (underlying map + contract metadata → per-observation O/H/L, missing-input cases); contract-length computation.
- **Prior art:** pure-function tests under `functions/tests/v2/historical-options-corpus/` (e.g. `contract-metadata.utils.test.ts`, `corpus-planner.service.test.ts`) and handler tests under `functions/tests/v2/partner/`.

## Out of Scope

- Rewriting or enriching the JSONL files; storing `io`/`ih`/`il` or any new fields in GCS.
- Any change to `TimeSeriesBuilderService`, the ts-build task, corpus seeding, or nightly append paths.
- The admin enrichment trigger, Cloud Tasks queue, pilot run, and one-time backfill — all eliminated by compute-at-read.
- Per-date Treasury yields for `r` and per-date dividend yields for `q` (deferred; compute-at-read makes these config changes, not re-backfills).
- Interpolated OHLC on the spread-time-series endpoints (could reuse the same calculator later).
- Intraday/real-time OHLC; observed market O/H/L (not available from the provider).
- Contract catalog and discovery changes (already shipped: `contractLengthBucket` filter).

## Technical Context

- Interpolated O/H/L are **theoretical values, not observed market quotes** — the unconditional `ohlcMethod`/`ohlcDisclaimer` envelope fields are an inviolable requirement.
- Latency: adds at most one Firestore year-shard read per covered year plus ~microseconds of BSM per observation; bounded by the existing 10 MiB response cap and 30s timeout.
- For symbols with splits (TQQQ), values are only as accurate as the stored `sc` split-coefficient data — the sanity log surfaces reconstruction drift.
- For dividend-paying symbols missing from the `q` map, `q = 0` introduces a few-percent distortion on long-dated contracts — acceptable for visualization, refine via config.
- `r = 4.0%` is a v1 constant; a ~50bps error is imperceptible in visualization candles.

## Further Notes

- ADR 0001 (`docs/partner/options-data/interpolated-ohlc-for-options-time-series.md`) is **superseded** by the compute-at-read decision; a new ADR will record the pivot and ADR 0001's status updated.
- The design doc (`docs/partner/options-data/interpolated-ohlc-design.md`) remains useful background for the formula and edge cases, but its storage/enrichment sections (§6, §9 Phase 2–3) are superseded.
- Suggested disclaimer text (from ADR 0001): *"Open, high, and low values are Black-Scholes interpolated from underlying OHLC and contract IV, not observed market quotes."*
