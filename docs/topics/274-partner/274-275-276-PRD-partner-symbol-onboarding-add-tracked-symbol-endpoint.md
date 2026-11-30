**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** #276  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Domain:** PARTNER  
**Type:** PRD  
**Status:** Approved  
**Created:** 2026-11-28  
**Last Updated:** 2026-11-28  

# PRD: Partner "Add to Tracked" endpoint (`partnerAddTrackedSymbolV2`)

## Problem Statement

Savant Trader (ST) lets a user file a symbol into a PRIMARY or SECONDARY interest list — the "promote" gesture. For that gesture to mean anything, the symbol must exist in SA's Tracked-Symbols Universe so the data pipeline produces D/W/M history for it, and ST must learn when that data is actually available so it can enable the symbol in its own `st-symbols` store and run its own per-symbol backfill.

Today there is no partner-callable way to enroll a symbol. ST's only options would be SA-side manual action or shipping an interim ST-side-only flow that leaves the symbol invisible to `partnerListTrackedSymbolsV2` — a "tracked" symbol that silently decays, since scanner badges and nightly sync are keyed on the universe.

ST filed `SA-REQUEST-add-to-tracked-endpoint.md` (rel-str repo, Thread #1345 / Topic #465) describing the ask: one authenticated POST per symbol at human triage pace, automatic `partner-symbol-added` publish on backfill completion, `source` attribution, idempotent re-add, machine-readable rejects, and ~1–2 minute add→publish expectations.

## Solution

A new partner HTTPS endpoint, `POST partnerAddTrackedSymbolV2`, that accepts `{symbol, source?}` and performs synchronous *enrollment* validation — format and idempotency checks that require no third-party call — then creates the `tracked-symbols` doc. Doc creation fires the existing `onSymbolAdded` trigger, which is extended to validate the symbol via SYMBOL_SEARCH Strict Match, hydrate the doc's AV fields, enforce a symbol-type allowlist, run the existing D/W/M + OVERVIEW backfill, and publish a terminal `partner-symbol-added` event on **every** outcome — `ready` or `failed`.

The endpoint never calls Alpha Vantage in-request: semantic validation lives in the trigger, where a single Strict Match call both validates the ticker and hydrates the doc. Rejections therefore arrive as `partner-symbol-added` `status:'failed'` events (typically seconds), not HTTP status codes — the pending record ST writes at call time resolves on every path.

### Stream A — The endpoint

`POST` JSON body `{symbol: string, source?: string}`. Authenticated by the partner OIDC path — service-account only (Google OIDC allowlist; no Firebase user tokens — this is a write endpoint). Performs format validation and idempotency handling against the `tracked-symbols` doc, then creates a minimal doc carrying `_source`, `_isActive`, timestamps, and the standard options-flag defaults. Response distinguishes `ACCEPTED`, `ALREADY_TRACKED`, `REACTIVATED`, and `INVALID_SYMBOL`.

### Stream B — Trigger validation + failure events

`onSymbolAdded` gains a SYMBOL_SEARCH step before backfill: Strict Match validation, `SUPPORTED_SYMBOL_TYPES` allowlist (`Equity` + `ETF` initially), and doc hydration. Every failure class — search reject, unsupported type, ambiguous match, D/W/M backfill failure — sets `onboarding_failed`, deactivates the doc, and publishes `status:'failed'` with a machine-readable `failureReason`. The overview-retry task likewise publishes `status:'ready'` with `companyInfoAvailable:false` when attempts exhaust, since the symbol is still usable. The `SymbolAddedPayloadV1` contract is extended with `status:'failed'` + `failureReason` + `source` pass-through.

## System Context

```mermaid
flowchart LR
    ST[ST backend\nrel-str-partner-caller-prod] -->|POST {symbol, source?}| EP[partnerAddTrackedSymbolV2]
    EP -->|validate + create doc| TS[(tracked-symbols)]
    TS -->|onDocumentCreated| OSA[onSymbolAdded trigger]
    OSA -->|Strict Match + hydrate + allowlist| AV[Alpha Vantage\nSYMBOL_SEARCH]
    OSA -->|D/W/M + OVERVIEW backfill| AV2[Alpha Vantage\nTime Series / Overview]
    OSA -->|enqueue on overview failure| TQ[Cloud Task:\noverview onboarding retry]
    OSA -->|status: ready | failed| PUB[Pub/Sub\npartner-symbol-added]
    TQ -->|status: ready/failed| PUB
    PUB -->|Eventarc cross-project| CON[ST subscriber\nprocessSymbolAdded]
    CON -->|enable st-symbols record| ST
    EP -.->|enumerates universe| LIST[partnerListTrackedSymbolsV2]
```

## User Stories

### US-1 — Enroll a new symbol

As the ST backend, I want to enroll a symbol into SA's tracked-symbols universe with one authenticated POST, so that a user's file-to-list gesture starts SA data collection without any SA-side manual step.

*Acceptance criteria:*
- Given an OIDC token from an allowlisted service account, `POST {symbol:"NVDA"}` returns `2xx` with a machine-readable status of `ACCEPTED`.
- A `tracked-symbols/NVDA` doc exists immediately after the response, with `_isActive:true`, `_createdAt`, `_lastUpdated`, `optionsEnabled:false`, `optionsEnabledHistory:[]`, and `_source` when supplied.
- The symbol appears in `partnerListTrackedSymbolsV2` output without waiting for backfill.
- No Alpha Vantage request is made inside the request path (verifiable via call logs/mocks).

### US-2 — Notified when data is ready

As the ST backend, I want a `partner-symbol-added` publish when the new symbol's D/W/M backfill (and overview, for equities) completes, so that my existing `processSymbolAdded` subscriber can enable the pending `st-symbols` record without any ST-side change to the happy path.

*Acceptance criteria:*
- After a successful add, a `partner-symbol-added` message publishes with `version:'v1'`, `status:'ready'`, `symbols:[symbol]`, `addedAtUTC`, `availableIntervals:[daily,weekly,monthly]`, and `companyInfoAvailable` reflecting the overview outcome.
- For non-equity types (ETF), the publish carries `companyInfoAvailable:false` and does not require an overview fetch.
- The publish fires automatically — no SA-side manual step — within the documented latency window.

### US-3 — Notified when enrollment fails

As the ST backend, I want a `partner-symbol-added` `status:'failed'` event with a machine-readable `failureReason` whenever the symbol can't be tracked, so that my pending record resolves to rejected instead of hanging forever.

*Acceptance criteria:*
- A symbol with no SYMBOL_SEARCH candidates publishes `status:'failed'`, `failureReason:'SYMBOL_NOT_FOUND'`.
- A symbol whose strict-matched `type` is outside `SUPPORTED_SYMBOL_TYPES` publishes `failureReason:'UNSUPPORTED_TYPE'`.
- A symbol with multiple strict matches surviving the US-region tiebreak publishes `failureReason:'AMBIGUOUS_MATCH'`.
- A symbol whose D/W/M fetch yields no usable data publishes `failureReason:'BACKFILL_FAILED'` — and its `_onboardingStatus` is `onboarding_failed`, never stranded at `pending`.
- Every `failed` publish marks the tracked doc `_isActive:false` so it drops out of `partnerListTrackedSymbolsV2`.

### US-4 — Idempotent re-add

As the ST backend, I want repeat adds of the same symbol to be safe and self-explanatory, so that retries, races, and previously-failed symbols behave predictably.

*Acceptance criteria:*
- Adding a symbol that exists and is active returns `ALREADY_TRACKED` — no doc mutation, no publish.
- Adding a symbol that exists but is inactive returns `REACTIVATED` and sets `_isActive:true`.
- Adding a symbol whose doc is `pending` or `onboarding_failed` deletes and recreates the doc so `onSymbolAdded` re-fires, and returns `ACCEPTED`.
- Concurrent adds of the same new symbol both return `ACCEPTED` and produce exactly one tracked doc.

### US-5 — Source attribution

As the ST backend, I want my `source` value echoed in the publish, so that `processSymbolAdded` can distinguish manual promotes (`source:'manual-add'` → skip NEW-inbox landing) from SA-initiated onboarding (lands in NEW as today).

*Acceptance criteria:*
- `POST {symbol:"X", source:"manual-add"}` results in a `partner-symbol-added` payload containing `source:'manual-add'`.
- The same `source` is stored on the doc as `_source` and survives into the publish whether it fires from `onSymbolAdded` or the overview-retry task.
- When `source` is absent from the request, the publish carries no `source` field — matching today's SA-initiated shape.

### US-6 — Type allowlist

As the SA operator, I want enrollment restricted to symbol types we can actually serve, so that exotic instruments never enter the universe and produce junk backfill.

*Acceptance criteria:*
- `SUPPORTED_SYMBOL_TYPES` is a named constant in the onboarding service, initially `['Equity','ETF']`.
- A strict match with `type` outside the allowlist publishes `failureReason:'UNSUPPORTED_TYPE'` carrying the observed type value.
- Widening the allowlist is a one-line change to the constant.

### US-7 — Synchronous format reject

As the ST backend, I want malformed requests rejected in the HTTP response, so that obvious bad calls surface immediately in my logs and caller.

*Acceptance criteria:*
- Missing/empty/non-string `symbol`, or a symbol failing the format pattern, returns `400` with `INVALID_SYMBOL`.
- Unknown fields in the body are ignored; `source` longer than a documented max is rejected or truncated per the endpoint contract.
- The endpoint responds `405` to non-POST methods and `204` to OPTIONS.

## Implementation Decisions

### Endpoint contract

- Name: `partnerAddTrackedSymbolV2` (V2 suffix matches the partner endpoint family). POST-only, JSON body `{symbol: string, source?: string}`.
- Auth: service-account only — Google OIDC SA against `ALLOWED_SERVICE_ACCOUNT_EMAILS` + `EXPECTED_GOOGLE_AUDIENCE`. No Firebase ID tokens (mutation endpoint; see `docs/partner/surface-auth-audit.md` F3/F5 — the SA-check must be enforced by the handler, not left optional). No AV secret needed — the endpoint makes no AV calls.
- Response envelope mirrors the partner list endpoint: `{ok, symbol, status, error?, code?, timestamp}` with `status` one of `ACCEPTED`, `ALREADY_TRACKED`, `REACTIVATED`, `INVALID_SYMBOL`. HTTP 2xx for all three success statuses, 400 for invalid input, 405 non-POST, 5xx unexpected.

### Idempotency matrix

| Existing doc state | Action | Response | Publish? |
|---|---|---|---|
| none | create minimal doc | `ACCEPTED` | via trigger |
| `_isActive:true` | none | `ALREADY_TRACKED` | no (deferred — see Out of Scope) |
| `_isActive:false` | set `_isActive:true` | `REACTIVATED` | no |
| `pending`/`onboarding_failed` | delete + recreate | `ACCEPTED` | via trigger |

### Doc create shape

Minimal enrollment doc: `{symbol, _source?, _isActive:true, _createdAt, _lastUpdated, optionsEnabled:false, optionsEnabledHistory:[]}` — options-flag defaults applied via the existing `withOptionsFlagDefaults` helper. AV payload fields (`name`, `type`, `region`, `currency`, `marketOpen/Close`, `timezone`, `matchScore`) are hydrated by the trigger's Strict Match step, not by the endpoint.

### Trigger changes

- `onSymbolAdded` gains a SYMBOL_SEARCH step *before* any backfill: fetch candidates → Strict Match (exact symbol equality case-insensitive + `matchScore===1.0`, exactly one; US-region preference as tiebreak) → on success, merge the match's AV fields into the doc and proceed; on failure, set `onboarding_failed` + `_isActive:false` and publish `status:'failed'`.
- `SUPPORTED_SYMBOL_TYPES` constant lives in the onboarding service; non-allowlisted strict matches fail as `UNSUPPORTED_TYPE`.
- D/W/M failure now terminates: set `onboarding_failed` + `_isActive:false` + publish `status:'failed','BACKFILL_FAILED'` — replacing the current behavior that leaves symbols stranded at `pending` with no publish.
- Overview-retry task: on max attempts, publish `status:'ready'` + `companyInfoAvailable:false` (symbol remains usable; the `onboarding_failed` doc status still records the overview leg's failure for ops).
- The Strict Match + hydrate logic is extracted into a shared onboarding service consumed by both `onSymbolAdded` and `bulkImportSymbolsV2` — bulk import behavior unchanged.

### Publish contract (v1 extension — flag to ST)

`SymbolAddedPayloadV1` gains optional `source?: string` and `status:'ready'|'failed'` with optional `failureReason`. `failureReason` values: `SYMBOL_NOT_FOUND`, `UNSUPPORTED_TYPE`, `AMBIGUOUS_MATCH`, `BACKFILL_FAILED`. `source` is pass-through from the request (stored as `_source` on the doc — underscore per the established bookkeeping-field convention — surfaced as `source` in the payload). ST must confirm their subscriber tolerates `status:'failed'`.

### Shared types

`TrackedSymbolV2` gains optional `_source?: string`; `TRACKED_SYMBOL_V2_FIELDS` gains `SOURCE: '_source'`. Rebuild shared before functions tests.

## Testing Decisions

### Handler seam

The endpoint's decision logic lives in a testable core (doc-state → action matrix) exercised with a mocked Firestore doc handle — mirrors the `.core.ts`/`.function.ts` split used by `set-options-enabled` and `symbol-ready` (`functions/tests/v2/symbol-flags/`). Cases: each matrix row, format rejects, unknown-field tolerance.

### Trigger validation seam

The Strict Match step is a pure function over candidate arrays (no strict match → reason, one match → hydrate fields, multi → US-region filter → match or `AMBIGUOUS_MATCH`, allowlist → `UNSUPPORTED_TYPE`) — mirrors `optionable-probe.service.test.ts` style. Success-path verify: `_isActive:false` + `onboarding_failed` + publish-args on each failure class.

### Publish seam

`publishSymbolAddedBatch` is the single publish seam; tests assert payload shape for `ready`, `ready+companyInfoAvailable:false`, and each `failed` reason, including `source` pass-through from both `onSymbolAdded` (doc-carried) and the overview-retry task (doc read). `validateSymbolAddedPayload` gets cases for the extended union.

### Prior art

`functions/tests/v2/symbol-flags/` (core-function split, mocked deps), `optionable-probe.service.test.ts` (service-level pure tests), and the existing schema validator tests. Per-repo rules: `cd functions && npx jest` and `npx tsc --noEmit` after `npm run build:shared`.

## Out of Scope

- **Re-publish on `ALREADY_TRACKED`** — deferred: ST's scanner UI already keys on the universe, so stale-cache adds shouldn't occur; the fix is a one-line publish if it ever surfaces.
- **Remove-from-tracked endpoint** — ST flagged as a future ask; the add contract is deliberately symmetric (`partnerRemoveTrackedSymbolV2` would share auth/shape).
- **Batch adds** — ST explicitly wants per-symbol only for v1.
- **Retry sweeper for pre-existing `pending`-stuck symbols** — the `BACKFILL_FAILED` terminal state fixes this going forward; symbols already stranded predate this feature and belong to a separate repair task.
- **Sync semantic rejects** — validation is async by design (see Further Notes); flagged to ST.
- **ST-side work** — `promoteToTracked` callable, pending record, subscriber changes — tracked in rel-str #1345.

## Technical Context

- **Latency:** the publish requires D/W/M + (equities) OVERVIEW backfill — three-to-four parallel AV calls. Typical add→publish is expected well under ST's ~1–2 minute assumption; the overview-retry path (up to 5 task attempts) is the long tail. Measure post-deploy and document the observed window.
- **Semantic rejects are async:** `SYMBOL_NOT_FOUND`/`UNSUPPORTED_TYPE`/`AMBIGUOUS_MATCH` arrive via `partner-symbol-added` `status:'failed'` (seconds), not HTTP — a documented deviation from ST's "synchronous reject preferred," in exchange for zero AV coupling in the endpoint.
- **AV cost:** exactly one SYMBOL_SEARCH call per doc-create event, plus the existing 3–4 backfill calls — unchanged from today's onboarding cost.
- **Failed docs are deactivated:** `failed` outcomes set `_isActive:false`, so bad symbols never pollute `partnerListTrackedSymbolsV2` (default `activeOnly:true`), and re-add via the pending/failed row of the idempotency matrix is always available as the retry mechanism.

## Further Notes

### Reference Source

- ST request doc: `docs/dev-notes/SA-REQUEST-add-to-tracked-endpoint.md` in the rel-str repo (ST-side Thread #1345 "Add to Tracked", Topic #465 "Watchlist management").
- Existing machinery: `onSymbolAdded` trigger, `processCompanyOverviewOnboardingTask`, `bulkImportSymbolsV2` (Strict Match precedent), `symbol-added.schema.ts` / `symbol-added.publisher.ts` (publish contract), `deploy-partner-endpoint.md` workflow (audience secret, invoker grants, verify steps).

### Naming Convention

- Doc field `_source` follows the established `_`-prefix bookkeeping family (`_createdAt`, `_isActive`, `_onboardingStatus`) — used only where that family already applies; no new underscore fields elsewhere.
- Publish payload field is `source` (no underscore), matching ST's stated schema `{symbols[], addedAtUTC, availableIntervals, source}`.

### ST-Facing Flags (contract deviations to confirm)

- Semantic rejects are `partner-symbol-added` `status:'failed'` events, not HTTP rejects.
- The v1 payload's `status` union widens to include `'failed'` + optional `failureReason`; subscriber must tolerate it.
- `source` is pass-through; absent → field omitted (today's behavior for SA-initiated adds).

### Deployment

Follows `.devin/workflows/deploy-partner-endpoint.md`: append both new endpoint URLs to `EXPECTED_GOOGLE_AUDIENCE`, grant `roles/run.invoker` on the lowercase Cloud Run service name to the three standard SAs, redeploy, verify via impersonated POST, update `partner-endpoint-inventory.md` and `partner-auth-and-audience.md`, plus a discovery doc under `docs/partner/`.
