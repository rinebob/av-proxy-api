# Interpolated OHLC for Options Time Series — Discovery Document

**Status:** In development — response contract frozen, fields not yet live. Lands on `partnerHistoricalOptionsContractV2` when the backend handler wiring ships; no endpoint or auth changes on your side.
**Audience:** Partner engineering teams (RS) rendering option price charts
**Last updated:** 2026-12-02

---

## Overview

`partnerHistoricalOptionsContractV2` returns a daily mark (mid-market) price per observation for a single option contract. Alpha Vantage's `HISTORICAL_OPTIONS` feed does **not** provide observed open/high/low for individual contracts, so candlestick charts cannot be rendered from the API response alone.

This feature adds **interpolated** `open`, `high`, and `low` to every interpolable observation, computed server-side at request time with the Black-Scholes-Merton (BSM) model: each price point re-prices the contract under that day's stored implied volatility, using the underlying equity's own open/high/low for that date. The result is a candle that shows how the option's *theoretical* price moved with the underlier — sufficient for candlestick rendering without any partner-side pricing model or access to underlying equity data.

**These are theoretical values, not observed market quotes.** Every response declares `ohlcMethod: "interpolated"` and a human-readable `ohlcDisclaimer` so the distinction is never ambiguous.

---

## Endpoint

| Property | Value |
|---|---|
| Function name | `partnerHistoricalOptionsContractV2` (unchanged — same endpoint) |
| HTTP method | `GET` |
| Request URL | `https://us-central1-alpha-vantage-proxy-api.cloudfunctions.net/partnerHistoricalOptionsContractV2` |
| Authentication | Unchanged — Google OIDC ID token from an allowlisted service account (see `docs/partner/partner-discovery.md`) |
| Request parameters | Unchanged — `symbol`, `contractID`, optional `startDate`/`endDate` |

No new endpoint, no new parameters, no auth changes. The feature is **additive**: a request that works today returns the same response plus the new fields described below.

---

## Response additions

### Per-observation fields

Each observation in `series` may additionally carry:

| Field | Type | Description |
|---|---|---|
| `open` | string? | `BSM(underlying_open)` for that date, 2 decimals |
| `high` | string? | `max(BSM(underlying_high), BSM(underlying_low))`, 2 decimals |
| `low` | string? | `min(BSM(underlying_high), BSM(underlying_low))`, 2 decimals |

**Presence semantics:** `open`/`high`/`low` are either all present or all absent on an observation — never null, never partially populated. Absence means the observation was not interpolable (missing stored IV, no underlying bar for that date, or a degenerate input such as `iv ≤ 0`). Treat key presence as the interpolable signal.

The `high`/`low` assignment is `max`/`min` of the two BSM evaluations rather than a positional map — for puts the BSM curve is downward-sloping, so `BSM(underlying_high)` can be *below* `BSM(underlying_low)`. You always get `low ≤ high`.

### Envelope fields

Unconditional on every successful response:

| Field | Type | Description |
|---|---|---|
| `ohlcMethod` | `"interpolated"` | Declares the method for any `open`/`high`/`low` in the payload |
| `ohlcDisclaimer` | string | Human-readable statement that O/H/L are BSM-interpolated, not observed quotes |
| `contractLength` | string | Contract-life bucket (e.g. `"2yr"`), classified from `firstObserved` → `expiration` — makes the response self-describing without a catalog call |

### Example

```json
{
  "ok": true,
  "symbol": "QQQ",
  "contractID": "QQQ260117C00050000",
  "expiration": "2026-01-17",
  "type": "call",
  "strike": "50",
  "startDate": "2026-01-02",
  "endDate": "2026-01-15",
  "ohlcMethod": "interpolated",
  "ohlcDisclaimer": "Open, high, and low values are Black-Scholes interpolated from underlying OHLC and contract IV, not observed market quotes.",
  "contractLength": "1m",
  "series": [
    {
      "date": "2026-01-02",
      "mark": "1.22",
      "open": "1.10",
      "high": "1.35",
      "low": "1.05",
      "bid": "1.20",
      "ask": "1.25",
      "implied_volatility": "0.22",
      "delta": "0.51"
    },
    {
      "date": "2026-01-05",
      "mark": "1.31",
      "bid": "1.29",
      "ask": "1.34",
      "implied_volatility": "0.21",
      "delta": "0.53"
    }
  ]
}
```

The second observation has no `open`/`high`/`low` — its stored IV (or the underlying bar) was unavailable that day. Sibling observations are unaffected.

---

## The interpolation model

For each interpolable observation, BSM is evaluated at the underlying's open, high, and low for the same date, holding the contract's stored IV and remaining parameters constant:

| Parameter | Value |
|---|---|
| Option price model | Black-Scholes-Merton (continuous dividend yield) |
| Underlying price | Underlying equity's observed o/h/l for that date, in as-traded terms for split-spanning contracts |
| Strike *K*, option type | From the contract ID / stored metadata |
| IV (*σ*) | The observation's own stored `implied_volatility` |
| Risk-free rate (*r*) | 4.0% constant (server config; may become per-date Treasury yields later — a config change, not a contract change) |
| Dividend yield (*q*) | Per-symbol constant: QQQ 0.5%, TQQQ 0%; other symbols default to 0% |
| Time to expiry (*T*) | Calendar days to expiration / 365 (exclusive day count); `T ≤ 0` → intrinsic value |
| Precision | 2 decimal places, serialized as strings like every other numeric field |

**As-traded semantics:** for contracts whose life spans a stock split (e.g. TQQQ's 2022 split), pre-split observations are priced on as-traded underlying prices, so the interpolated candle reflects what the contract was actually trading at then — `BSM(S_as-traded)` stays within a few cents of the observed mark.

---

## Degradation behavior

| Condition | Behavior |
|---|---|
| Observation missing IV or underlying bar | No `open`/`high`/`low` on that observation only |
| Underlying series fetch fails server-side | Response still succeeds; all observations mark-only; envelope fields still emitted |
| Underlying fetch retried | One server-side retry before degrading |
| Ranged request (`startDate`/`endDate`) | Interpolation computed for the returned slice only |
| Auth failure / symbol not options-enabled | Byte-identical to current 401/403/gate responses |

The endpoint never hard-fails on interpolation problems — a mark-only series with the envelope fields is always a valid response. Server-side, a divergence between `BSM(underlying_close)` and the observed mark beyond a configured ratio (10%) logs a warning; the response is unaffected.

---

## Integration guidance

- **Rendering:** use `mark` as the candle's close; render a candlestick only when `open`/`high`/`low` are all present, otherwise fall back to a mark-line segment for that date.
- **Disclosure:** display `ohlcDisclaimer` (or equivalent wording keyed off `ohlcMethod === "interpolated"`) wherever interpolated candles are shown. These values are model outputs — do not present them as traded prices.
- **Numeric parsing:** fields are strings, consistent with the rest of the contract — parse to number before charting.
- **No lock-in:** all additions are additive; ignoring the new fields leaves existing integrations untouched.

## Non-goals

- Not observed quotes, not for settlement or mark-to-market accounting.
- No bid/ask/volume intraday data — only the four interpolated price points.
- Per-date risk-free rates and per-date dividend yields are deferred; current values are per-symbol constants (see model table).

---

## Related docs

- `docs/partner/options-data/historical-options-contract-v2-discovery.md` — the host endpoint (auth, parameters, base response shape)
- `docs/partner/partner-discovery.md` — auth model and operational checklist
- `docs/partner/options-data/interpolated-ohlc-for-options-time-series.md` — internal ADR history (superseded design decisions; background only)
