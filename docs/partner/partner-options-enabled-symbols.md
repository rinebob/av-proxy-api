# Partner API: Options-Enabled Symbol List

## Overview

`partnerListTrackedSymbolsV2` returns the full list of symbols Savant tracks,
with per-symbol flags. Filtering on `optionsEnabled=true` returns the
**options-data universe** — the set of symbols for which options-chain corpus,
IV metrics, and related options endpoints are available.

Use cases:

- Drive a watchlist/universe of symbols eligible for options endpoints.
- Poll periodically to detect newly enabled or disabled symbols
  (`optionsEnabledHistory` carries the change log per symbol).

---

## Endpoint

> Replace `<BASE_URL>` with the deployed Cloud Functions base for the partner
> APIs (same host as `partnerTimeSeriesV2`).

**HTTP Method**

- `GET`

**Path**

- `/partnerListTrackedSymbolsV2`

**Example URL**

```text
GET <BASE_URL>/partnerListTrackedSymbolsV2?optionsEnabled=true
```

---

## Authentication

Same auth model as the other partner endpoints — **service account only**:

- `Authorization: Bearer <OIDC ID token>` minted by an **allowlisted Google
  service account**
- The token must carry `aud` = the exact deployed service URL **and** an
  `email` claim (mint with `--include-email`)
- Firebase user tokens are rejected (`403`)

Setup and minting examples: `docs/partner/partner-integration.md`.

```bash
TOKEN=$(gcloud auth print-identity-token \
  --audiences="<SERVICE_URL>" \
  --include-email)

curl -sS -H "Authorization: Bearer $TOKEN" \
  "<SERVICE_URL>?optionsEnabled=true&limit=5000"
```

---

## Query Parameters

| Name | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `optionsEnabled` | string | No | — | `'true'`/`'false'` — equality filter on the flag. **The options universe is `optionsEnabled=true`.** Any other value is ignored. |
| `optionable` | string | No | — | `'true'`/`'false'` — equality filter on the probe result (whether AV serves options for the symbol). Distinct from `optionsEnabled` (an admin decision). |
| `activeOnly` | string | No | `true` | `'true'` limits to active (`_isActive`) tracked symbols. `'false'` returns all. |
| `limit` | number | No | `1000` | Page size, soft-capped at `5000`. |
| `offset` | number | No | `0` | Pagination offset. |
| `sortBy` | string | No | `symbol` | Sort field: `symbol`, `name`, `type`, `region`, `currency`, `_createdAt`, `_lastUpdated`, `companyInfo.Sector`, `companyInfo.Industry`, `companyInfo.Country`, `companyInfo.marketCap`, `companyInfo.beta`. Invalid values fall back to `symbol`. |
| `sortDirection` | string | No | `asc` | `asc` or `desc`. |

**Filter semantics (important):** the flag filters are exact-match. A symbol
document **lacking** the field does not match either `=true` or `=false` —
symbols that were never probed drop out of filtered results entirely. With
`optionsEnabled=true` this is what you want; just don't infer that
`total - enabledCount` equals "explicitly disabled".

---

## Response: Success (200)

```json
{
  "ok": true,
  "symbols": [
    {
      "symbol": "AAPL",
      "name": "Apple Inc",
      "type": "Equity",
      "region": "United States",
      "marketOpen": "09:30",
      "marketClose": "16:00",
      "timezone": "UTC-04",
      "currency": "USD",
      "matchScore": "1.0000",
      "_createdAt": "2025-01-15T14:22:10.000Z",
      "_lastUpdated": "2026-11-30T09:41:03.000Z",
      "_isActive": true,
      "optionsEnabled": true,
      "optionable": true,
      "optionableCheckedAt": "2026-09-12T18:03:44.000Z",
      "companyInfo": { "Sector": "TECHNOLOGY", "Industry": "..." }
    }
  ],
  "total": 129,
  "limit": 1000,
  "offset": 0,
  "timestamp": "2026-12-03T18:12:00.000Z",
  "processingTimeMs": 87
}
```

### Symbol fields

| Field | Type | Notes |
|-------|------|-------|
| `symbol` | string | Ticker (uppercase). |
| `name` / `type` / `region` / `marketOpen` / `marketClose` / `timezone` / `currency` / `matchScore` | string | From AV `SYMBOL_SEARCH` hydration; may be empty for endpoint-created docs. |
| `_createdAt` / `_lastUpdated` | string \| null | ISO-8601 timestamps. |
| `_isActive` | boolean | Active tracking flag (see `activeOnly`). |
| `optionsEnabled` | boolean | **The flag you're filtering on.** Defaults `false` when the field is absent on the doc. |
| `optionable` | boolean | Present only when the options-availability probe has run. Absent = unprobed (not `false`). |
| `optionableCheckedAt` | string | ISO timestamp of the last optionable probe. Optional. |
| `optionableProbeSummary` / `optionableProbeError` | object | Probe diagnostics. Optional. |
| `optionsEnabledHistory` | array | Change log: `{ enabled, changedAt, changedBy }` entries. Optional — use it to build a "newly enabled" feed. |
| `companyInfo` | object | Sector/industry/marketCap etc. Present only after the overview refresh runs for the symbol. |

---

## Recommended call patterns

**Full options universe (current members):**

```text
GET /partnerListTrackedSymbolsV2?optionsEnabled=true&limit=5000
```

**Detect changes since last poll:**

```text
GET /partnerListTrackedSymbolsV2?optionsEnabled=true&sortBy=_lastUpdated&sortDirection=desc&limit=100
```

`optionsEnabledHistory` on each symbol tells you when it was flipped and by
whom; `_lastUpdated` ordering surfaces recent changes first. A daily poll of
the full list is also reasonable — the enabled set is ~130 symbols and fits
in one page.

---

## Errors

| Status | Body | Cause |
|--------|------|-------|
| `401` | `{ ok: false, error, code }` | Missing/expired OIDC token, wrong `aud`, or missing `email` claim. |
| `403` | `{ ok: false, error, code }` | Valid token but the SA email is not allowlisted (or a Firebase token was sent). |
| `405` | `{ ok: false, error: 'Method Not Allowed' }` | Non-GET request. |
| `500` | `{ ok: false, error, code: 'INTERNAL_ERROR' }` | Server-side failure — retry with backoff. |

---

## Notes

- There is **no CORS** on this endpoint — it is server-to-server only. Browser
  clients use the separate `listSymbolsV2` (Firebase-auth) endpoint.
- Rate expectations: this is a cheap Firestore query; polling once or twice a
  day is plenty. There is no change webhook for the flag today — poll.
- Related endpoints gated by the same flag: `partnerIvMetricsV2`,
  `partnerIvRankV2`, `partnerSwingSetsV2`, options corpus endpoints — all
  return `403 OPTIONS_NOT_ENABLED` for symbols where `optionsEnabled` is not
  `true`, so this list is the authoritative eligibility set.
