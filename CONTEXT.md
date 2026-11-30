# Context — Domain Glossary

**Scope:** Historical options time-series corpus, partner + consumer API surfaces, interpolated OHLC enrichment, and contract discovery.

---

## Glossary

### Raw Corpus

The collection of gzipped daily option-chain snapshots fetched from Alpha Vantage `HISTORICAL_OPTIONS`, stored at `historical-options/v1/{SYMBOL}/{YYYY-MM-DD}.json.gz` in `av-hist-options-corpus-bucket`. One object per `(symbol, trading date)` containing the full validated provider response.

### Time Series

A per-contract JSONL file stored at `time-series/v1/{SYMBOL}/{CONTRACT_ID}.jsonl` in `av-options-time-series-bucket`. One observation per line, ordered ascending by date. Built by pivoting the raw corpus from daily snapshots into per-contract life-of-contract series.

### Observation

A single line in a time-series JSONL file. Represents one trading day's data for one contract. Contains compact-aliased fields: `d` (date), `l` (last), `m` (mark), `b` (bid), `bs` (bid_size), `a` (ask), `as` (ask_size), `v` (volume), `oi` (open_interest), `iv` (implied_volatility), `de` (delta), `g` (gamma), `t` (theta), `ve` (vega), `r` (rho).

### Interpolated OHLC

Open, high, and low values for an observation that are **not observed market quotes** but are computed by running the underlying's daily open, high, and low prices through the Black-Scholes-Merton model alongside the contract's stored implied volatility, strike, time-to-expiration, risk-free rate, and dividend yield. The mark serves as the close. Computed **at request time** inside the partner contract-series endpoint and returned as `open`, `high`, `low` in the API response — never stored in the JSONL. Fields are absent (not flat-filled) on observations where interpolation was impossible. Supersedes the earlier stored-field design (ADR 0001).

### Mark

The observed mid-market price for a contract on a given trading day, as provided by Alpha Vantage. Serves as the close value in the OHLC candle. Stored as `m` in the JSONL, expanded to `mark` in the API response.

### Contract Length

A classification bucket representing the observed lifespan of a contract from its first appearance in the corpus to its expiration date. Computed from the calendar-day span between `firstObserved` and `expiration`. Buckets: `1d`, `1w`, `2w`, `1mo`, `2mo`, `3mo`, `6mo`, `1yr`, `2yr`, `3yr`, `3yr+`. Stored as `contractLengthBucket` on `ts-contracts` catalog docs (filterable via the partner catalog endpoint) and returned in the contract-series response envelope. Used for UI filtering.

### Enrichment Pass

~~A one-time administrative operation that processes existing time-series JSONL files to add interpolated OHLC values and contract-length metadata.~~ **Superseded** — interpolated OHLC is computed at request time in the partner endpoint; no file rewrites occur. The term survives only in older docs (ADR 0001, the original design doc).

### OHLC Method

A field (`ohlcMethod`) returned in the contract-series API response envelope. Value is `"interpolated"`, present unconditionally on every successful response. Accompanied by `ohlcDisclaimer`, a static human-readable string clarifying that O/H/L values are Black-Scholes interpolations, not observed market quotes.

### Black-Scholes-Merton Model

The options pricing model used for interpolation. Extends the standard Black-Scholes formula with a continuous dividend yield parameter (*q*). Inputs: underlying price (*S*), strike (*K*), time-to-expiration in years (*T*), risk-free rate (*r*), dividend yield (*q*), implied volatility (*σ*), and option type (call/put). When *T* ≤ 0, intrinsic value is used. All output values are clamped to non-negative.

### Underlying OHLC

The split-adjusted daily open, high, and low prices for the symbol underlying an option contract. Sourced from the `sa-time-series` Firestore collection (`symbol-data/{SYMBOL}/sa-time-series/av-daily-adjusted/years/{YEAR}`). Fetched once per request for the years covering the response range and held in memory as a date-keyed map during interpolation.

### As-Traded Underlying Price

The unadjusted market price of the underlying on a given date — the scale in which contract strikes and marks are denominated. Reconstructed from split-adjusted bars by removing the cumulative product of per-bar split coefficients (`sc`) for all splits after that date, so that `S` and `K` share a scale when a contract's life spans a split.

### Contract Discovery

The process of determining which option contracts exist in our GCS storage for a given symbol. OCC option tickers are publicly known and traded contracts are published by exchanges, but the question for consumers is: *does this particular contract exist in our database, and is there data for it?* Contract discovery answers this by reading the File Viewer Index. Two access paths exist: an internal admin Cloud Function (full access, includes raw file content) and a partner + consumer API surfaces endpoint (metadata only, contract IDs + attributes). See ADR 0002.

### File Viewer Index

A derived Firestore cache that enables fast lookup of time-series contracts by expiration date or strike price. Stored at `options_file_index/{SYMBOL}/ts_expirations/{DATE}` and `options_file_index/{SYMBOL}/ts_strikes/{STRIKE}`. GCS remains the source of truth; the index is a cache that can be rebuilt from GCS filenames at any time. Maintained by the time-series builder on every file write. See ADR 0002.

### Storage File Viewer

An internal admin Angular page at `/storage-file-viewer` that provides a searchable, filterable interface for browsing file contents in the AV historical options GCS buckets (time-series and corpus). Three-pane layout: search controls across the top, file list on the left, file content viewer on the right. Requires `admin` role.

### Spread

A multi-leg options position composed of two or more individual option contracts on the same underlying symbol. Each leg has an expiration, strike, option type (call/put), and direction (long/short). The spread has a single daily price computed from the mark prices of its constituent legs, weighted by direction. Supported Phase 1 types: vertical, straddle, strangle, iron condor.

### Spread Leg

A single option contract within a spread. Defined by `{ expiration, strike, optionType, direction }`. The server constructs the OCC contract ID from these parameters to locate the contract's time-series JSONL file in GCS. No Firestore lookup is needed.

### Spread Pricing Engine

The service that computes a spread time series from individual leg time series. For each trading day in the intersection of all leg date ranges, it resolves each leg's mark price (via the mark fallback chain), computes the spread price as `sum(long leg marks) − sum(short leg marks)`, and computes spread-level Greeks as the signed sum of stored leg Greeks. No Black-Scholes computation is needed — Greeks are linear and already stored per observation.

### Mark Fallback Chain

The resolution order for determining a leg's daily mark price when the `mark` field is missing from the observation: (1) use `mark` if present, (2) compute `(bid + ask) / 2` if both are present, (3) carry forward the last known resolved mark, (4) skip the day. The fallback chain is defensive — data integrity tests confirm edge cases are rare in the actual dataset.

### Spread Time Series

A daily time series for a spread position, where each observation contains the spread price and spread-level Greeks (delta, gamma, theta, vega, rho). The series covers the intersection of all leg date ranges. Dates within the range where one or more legs have unresolvable data are surfaced in a `gaps` array. Returned as JSON numbers (not strings) with fixed precision: 2 decimals for price/delta/theta/vega/rho, 4 decimals for gamma.

### Strategy Scan

A planned async operation (Phase 3) that enumerates every instance of a strategy template across the historical dataset (e.g., "open a 1-month ATM iron condor every trading day, hold to expiration"), computes each spread's time series via the Spread Pricing Engine, and writes all results to GCS as a single downloadable file. Uses Cloud Tasks for parallel processing. Not yet implemented.

### Company Info

The subset of Alpha Vantage company overview fields denormalized onto each `tracked-symbols` document (`companyInfo` field). Originally restricted to stable identity/classification fields (name, sector, industry, exchange, country, etc.); expanded under Topic #88 to include the volatile numeric fields `marketCap` and `beta` so the collection can be sorted by them without joining `symbol-data`. Values are only as fresh as the symbol's last OVERVIEW refresh (TTL ~7–30 days).

### Earnings Event Calendar

A planned system that ties options trading strategies to earnings dates. For each tracked symbol, the earnings timeline is synthesized from three Alpha Vantage endpoints: EARNINGS (historical actuals), EARNINGS_ESTIMATES (forward estimates), and EARNINGS_CALENDAR (upcoming dates). Options strategies around earnings have specific timing windows (e.g., 60-45 days before earnings, 1 day before, day-of, post-earnings volatility crush). Since earnings dates are known 3 months out from EARNINGS_CALENDAR, the event calendar can compute all strategy start dates upfront and schedule timed triggers for each phase. Repeats every quarter for each tracked symbol. The three AV endpoints are the data layer; the event calendar and strategy triggers are a future phase that consumes this data. See Topic #33.

### Swing File

A Firestore document that stores the output of a ZigZag indicator run for one `(symbol, paramsId)` pair. Contains the sequence of swing pivots (local price extrema) plus confirmation metadata. Swing files are the canonical input used by ST's swing-analysis page and by the options-corpus seeding pipeline to determine which dates are analytically interesting. See Topic #102.

### ZigZag Pivot

A local maximum or minimum in price that the ZigZag algorithm identifies after a configurable percentage reversal (`devThreshold`) and confirmation window (`rightDepth`). A pivot first *paints* at bar `t` and only becomes *confirmed* `rightDepth` bars later. Corpus seeding must react to confirmed pivots, not painted ones, to avoid phantom dates. See Topic #102.

### Canonical ZigZag Config

One of four fixed parameter sets used by SA to generate swing files for every tracked symbol: `(devThreshold/leftDepth/rightDepth) = 10/10/10, 5/5/5, 3/3/3, 2/2/2`. Custom configs may be previewed in ST but are never persisted in SA. The `paramsId` is derived deterministically from these parameters so doc keys match across ST and SA. See Topic #102.

### Options-Enabled Symbol

A tracked symbol that has been curated for options analysis. Defined by an `optionsEnabled` boolean on the `tracked_symbols` document. Flipping the flag on triggers corpus seeding for that symbol's historical pivot dates; flipping it off stops new corpus growth. Distinct from `optionable`, which is the factual property of having listed options. See Topic #102.

### Symbol IV Series

A per-symbol time series of underlying-level implied volatility, synthesized from the daily option-chain snapshots in the Raw Corpus rather than fetched from any provider — no provider sells it. Each point is produced by a pluggable **metric computer** evaluated over one day's chain. History is sparse by design: it exists only for dates that have a corpus snapshot (pivot dates historically; every trading day going forward via the nightly fetch). See Topic #158.

### IV30

A constant-maturity implied volatility: the 30-day implied vol of the underlying as a single number per trading day. Computed per expiration by linear-interpolating the OTM-side IV (put below, call above) across the two strikes bracketing the underlying's daily-adjusted close, then interpolating the two expirations bracketing 30 days in total variance (σ²·T). When no expiration pair brackets the tenor, the nearest expiration is used and the observation is stamped with a fallback method rather than dropped. See Topic #158.

### Current Swing Extreme

The latest interim high or low observed while the current swing is still unfolding. A confirmed pivot is only established when price reverses by the configured threshold and the swing completes. Until then, the current swing extreme may advance each trading day. The swing file exposes this value so the options-corpus pipeline can fetch the latest extreme's chain snapshot, update per-contract time series, and remove prior interim snapshots from GCS. See Topic #102.


### Signoff Text

A routine SMS sent when a pipeline run's work is fully done — last interval complete and PDR published — confirming "our work is done for that run." Carries run identity, market date, per-interval symbol counts, failure count, PDR confirmation, and duration in verbose readable prose (≤2 SMS segments). Four per trading day: intraday 0800/1000/1200 PT ticks and the POST A run. See Topic #198.

### Hard-Down Exception

An SMS-worthy failure condition limited to total failures: run doc missing, PDR never sent, or orchestrator never started — detected by watchdog absence checks, not by error logs. Partial failures never text; they surface inside the Signoff Text's counts. Canonical condition names: `run_missing` (no run doc), `orchestrator_no_start` (run doc exists, zero jobs created), `pdr_missing` (jobs exist, no PDR); `no_jobs` marks an expected empty B/C retry and never texts. See Topic #198.

### Canonical Alert Event

The single in-repo emission point for operator notifications: pipeline code emits a structured event carrying the fully composed SMS text, separating message composition (versioned, unit-testable code) from delivery (a dedicated Twilio sender — Cloud Monitoring SMS was rejected because it cannot carry composed text). Emitted via `emitOpsAlert` — a fail-safe seam that writes a greppable `ops.alert` log line then persists a dedupe audit doc at `ops-alerts/{alertKey}` and never throws. See Topic #198.

### Alert Key

The deterministic dedupe/identity string on a Canonical Alert Event (`alertKey`) — built only via the `opsAlertKey` builders, e.g. `signoff:intraday:{date}:{tick}`, `signoff:post:{date}:{seq}`, `exception:intraday:{date}:{tick}:{condition}`, `exception:post:{date}:{seq}:{interval}:{condition}`. It doubles as the audit doc id under `ops-alerts/` (and the claim doc id under `ops-alert-claims/`), so re-emitting the same key overwrites rather than duplicates. See Topic #198.

### Applied Splits

The per-doc `appliedSplits: string[]` field on `sa-time-series` docs (W/M shards, monthly `all`, daily shards): the YYYY-MM-DD split-history dates the doc's stored values already reflect. The W/M merge writers apply each unapplied `symbol-data/{symbol}.splitHistory` entry exactly once via `applyPendingSplitsToStoredBars`, then persist the updated set; backfills seed it on every written doc (injected dates for W/M, provider `sc` dates for daily); the daily split-remediator maintains it via `arrayUnion`. Docs predating the field self-heal: a retained `sc` marker on a split's containing bar is treated as evidence the split is already applied. Reason: stored bars permanently retain `sc` markers, so re-running the backwards pass over them re-divided pre-split bars on every merge — progressive decay. See Topic #270 / Task #271.

### Daily Corpus Coverage

The invariant that every options-enabled symbol has a Raw Corpus object for **every trading day** in `[daily coverage floor .. latest completed trading day]` — contrasted with the corpus's historically sparse coverage (pivot dates + nightly days only). `optionsEnabled` is itself the opt-in (a deliberately curated gate — no parallel flag exists). Maintained by the **calendar-coverage reconciler**: a scheduled diff of expected trading days vs. stored corpus objects that enqueues a seed task per gap. The **daily coverage floor** (2026-01-01) is deliberately distinct from the absolute corpus floor (2019-01-01) — daily density is only required back to the daily floor; pre-2026 coverage remains pivot-sparse by design. See Topic #213.

### Interim Bar

The in-progress weekly or monthly bar representing the current incomplete period in `sa-time-series`. Rewritten in place as each day's compact refresh lands; carries `barStatus` 0 until the period closes, then 1. Correct lifecycle requires the next merge to overwrite it — the merge identifies it by calendar period (week/month), not by stored date label, because AV's label for the interim bar drifts day to day. See Topic #270.

### Ghost Bar

A stale Interim Bar permanently stranded at an interior position of a stored W/M bars array: an out-of-order merge appended it while a newer bar already occupied the tip, and `sort()` buried it mid-tail. Signature: duplicate week/month at position -2/-3 with **no `barStatus`**, never revisited by later merges (which only inspect the last bar). Prod census: 38 weekly instances. See Topic #270.

### Tracked-Symbols Universe

The global list of symbols SA maintains data for, stored in the `tracked-symbols` Firestore collection (one doc per symbol, doc id = uppercase ticker) and enumerated by `partnerListTrackedSymbolsV2` (`activeOnly` defaults true, filtering on `_isActive`). Enrollment paths: the internal `saveTrackedSymbol` callable, the `bulkImportSymbolsV2` callable, and the partner `partnerAddTrackedSymbolV2` endpoint. Creating the doc fires `onSymbolAdded`, which drives Symbol Onboarding. See Topic #274.

### Symbol Onboarding

The lifecycle that runs when a `tracked-symbols` doc is created: SYMBOL_SEARCH Strict Match validation + doc hydration (name/type/region/currency) → D/W/M adjusted backfill → Company Overview fetch (equity types only) → `_onboardingStatus` transitions (`pending` → `price_data_ready` → `ready`, or `onboarding_failed`) → a terminal `partner-symbol-added` publish (`status:'ready'` or `status:'failed'` + `failureReason`). Non-allowlisted types (`SUPPORTED_SYMBOL_TYPES`, initially `Equity` + `ETF`) reject as `UNSUPPORTED_TYPE`. See Topic #274.

### Strict Match

The SYMBOL_SEARCH validation rule that decides whether Alpha Vantage carries a requested ticker: a candidate whose `symbol` equals the requested symbol (case-insensitive) **and** whose `matchScore` is `1.0`. Exactly one strict match accepts; a US-region preference breaks multi-match ties before declaring `AMBIGUOUS_MATCH`; zero candidates rejects as `SYMBOL_NOT_FOUND`. Shared by `bulkImportSymbolsV2` and partner symbol onboarding. See Topic #274.

### Partner Surface vs Consumer Surface

The two API surfaces in this service, distinguished by caller environment — **not** by customer. Both serve the SA family of apps; there are no external/third-party consumers. `partner*` endpoints (`partnerIvMetricsV2`, `partnerIvRankV2`, `partnerHistoricalOptionsV2`, …) authenticate GCP service-account OIDC tokens against `ALLOWED_SERVICE_ACCOUNT_EMAILS` — callers are SA-authed backends in the family (today: ST/rel-str's backend via `rel-str-partner-caller-prod`, ops SAs, `maintenance-bot`). Bare-named endpoints (`getIvMetricsV2`, `listSymbolsV2`, `getSymbolDetailsV2`, …) use `withCors` + Firebase `authenticateRequest` — callers are browser users of SA's own apps (the Angular app hosted on this project's App Hosting backend `av-proxy-api`) signed into this Firebase project; any valid ID token is accepted. The split exists because each environment can only produce one credential type — a browser cannot hold SA keys, a backend job has no signed-in user — so shared read logic lives in domain-layer seams (e.g. `symbol-metrics/iv-metrics-query.ts`) with two thin auth/gating shells on top. Partner surfaces additionally gate options data on `optionsEnabled` (explicit 403); consumer surfaces return empty rows since the app itself manages that set.
