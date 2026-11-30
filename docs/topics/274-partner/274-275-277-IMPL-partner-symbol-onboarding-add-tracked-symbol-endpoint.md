**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** #277  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Domain:** PARTNER  
**Type:** IMPL  
**Status:** Complete  
**Created:** 2026-11-29  
**Last Updated:** 2026-11-30  

# Implementation Plan — BE: Partner add-to-tracked endpoint + trigger-side validation

## Architecture overview

One partner HTTPS endpoint (`partnerAddTrackedSymbolV2`) writes a minimal `tracked-symbols/{SYMBOL}` doc; the pre-existing `onSymbolAdded` `onDocumentCreated` trigger is the single onboarding engine. The trigger gains a validation/hydration front-step (SYMBOL_SEARCH Strict Match + type allowlist) that runs **only when the doc lacks AV fields** — partner-born docs are skeletal, internal/bulk-born docs arrive already hydrated and take the identical code path they do today. Every outcome terminates in a `partner-symbol-added` publish: `ready` on success, `failed` + `failureReason` on every rejection/degradation class, `ready` + `companyInfoAvailable:false` when overview retries exhaust.

```
POST {symbol, source?} ──► endpoint: format + doc-state matrix ──► doc write/create
                                                                   │ onDocumentCreated
                                                                   ▼
                                        ┌── doc has `type`? ── no ──► SYMBOL_SEARCH
                                        │                            ├─ strict match → merge AV fields
                                        │                            ├─ no match     → onboarding_failed + publish failed
                                        │                            ├─ ambiguous    → onboarding_failed + publish failed
                                        │                            └─ bad type     → onboarding_failed + publish failed
                                        ▼ (yes: hydrated docs skip entirely)
                              existing D/W/M + OVERVIEW backfill
                                        │
                        ┌─ D/W/M ok ────┴─ D/W/M fail ──────────────┐
                        ▼                                            ▼
        equity? overview ok/retry → ready publish      onboarding_failed + _isActive:false
                        │                              + publish failed/BACKFILL_FAILED
        overview max-attempts → doc stays onboarding_failed,
          publish ready + companyInfoAvailable:false
```

## Boundary

**In scope (this Blueprint):**
- Shared type additions (`_source`, `SOURCE` field key) — two lines riding inside BE per Blueprint decision.
- Publish schema extension + validator.
- New `symbol-onboarding.service.ts` (strict-match extraction + `resolveSymbolOnboarding` + `SUPPORTED_SYMBOL_TYPES`).
- `onSymbolAdded` trigger changes (search-if-unhydrated, failure publish, source pass-through, `pending` dead-end fix).
- `company-overview-onboarding.task.ts` changes (max-attempts publish, `_source` read, superseded-doc guard).
- `bulkImportSymbolsV2` refactor to the extracted strict-match helper — **behavior identical**.
- New endpoint + core + `index.ts` export.
- Post-deploy runbook steps (`.devin/workflows/deploy-partner-endpoint.md`) + ST-facing contract note.

**NOT in scope:** re-publish on `ALREADY_TRACKED`, remove-from-tracked, batch adds, sweeper for pre-existing `pending`-stuck docs, any FE/consumer-app change, any change to `saveTrackedSymbol`.

## Files

```
shared/alpha-vantage/av-symbol-search.ts                                  — modified: TrackedSymbolV2._source, FIELDS.SOURCE
functions/src/v2/partner/schemas/symbol-added.schema.ts                   — modified: status union, failureReason, source, validator
functions/src/v2/alpha-vantage/services/symbol-onboarding.service.ts      — NEW: strict match + allowlist + hydrate resolution
functions/src/v2/alpha-vantage/bulk-import/bulk-import-symbols.function.ts — modified: use strictMatchCandidates (behavior identical)
functions/src/v2/alpha-vantage/triggers/on-symbol-added.core.ts           — NEW: extracted decision logic from .function.ts
functions/src/v2/alpha-vantage/triggers/on-symbol-added.function.ts       — modified: thin dep-wiring shell over core
functions/src/v2/alpha-vantage/tasks/company-overview-onboarding.task.ts  — modified: max-attempts publish, _source, supersede guard
functions/src/v2/partner/add-tracked-symbol.core.ts                       — NEW: doc-state matrix core (testable)
functions/src/v2/partner/add-tracked-symbol-partner.ts                    — NEW: HTTPS endpoint shell
functions/src/index.ts                                                    — modified: export partnerAddTrackedSymbolV2
functions/tests/v2/partner/add-tracked-symbol.test.ts                     — NEW: core matrix + format rejects
functions/tests/v2/alpha-vantage/symbol-onboarding.service.test.ts        — NEW: strict match / tiebreak / allowlist
functions/tests/v2/alpha-vantage/on-symbol-added.test.ts                  — NEW: trigger core — hydrated skip, failure publishes
functions/tests/v2/partner/symbol-added.schema.test.ts                    — NEW or extend existing: extended-union validation
functions/tests/v2/alpha-vantage/company-overview-onboarding.test.ts      — NEW: max-attempts publish, supersede guard
docs/partner/add-tracked-symbol-endpoint.md                               — NEW: ST-facing contract note (request/response, events)
```

## Modules

### 1. `shared/alpha-vantage/av-symbol-search.ts` — `TrackedSymbolV2`, `TRACKED_SYMBOL_V2_FIELDS` (modified)

Add `_source?: string` to `TrackedSymbolV2` with the other `_`-prefixed bookkeeping fields (comment: enrollment source attribution, echoed into `partner-symbol-added`). Add `SOURCE: '_source'` to `TRACKED_SYMBOL_V2_FIELDS`. Rebuild shared (`npm run build:shared`) before functions work.

### 2. `v2/partner/schemas/symbol-added.schema.ts` — `SymbolAddedPayloadV1` + validator (modified)

```ts
export const SYMBOL_ADDED_FAILURE_REASONS = [
  'SYMBOL_NOT_FOUND', 'UNSUPPORTED_TYPE', 'AMBIGUOUS_MATCH', 'BACKFILL_FAILED',
] as const;
export type SymbolAddedFailureReason = (typeof SYMBOL_ADDED_FAILURE_REASONS)[number];

export interface SymbolAddedPayloadV1 {
  version: 'v1';
  symbols: string[];
  addedAtUTC: string;
  status: 'ready' | 'failed';
  availableIntervals: TimeSeriesInterval[];   // may be empty when status === 'failed'
  companyInfoAvailable?: boolean;
  failureReason?: SymbolAddedFailureReason;   // required when status === 'failed'
  source?: string;                            // pass-through from add request
}
```

Validator changes: accept `'failed'`; when `failed`, require `failureReason` ∈ `SYMBOL_ADDED_FAILURE_REASONS` and allow `availableIntervals` to be empty; `ready` still requires non-empty. `source` validated as non-empty string when present. Publisher (`symbol-added.publisher.ts`) already flows `status` into message attributes — `failed` rides through for attribute-based routing with no publisher change.

### 3. `v2/alpha-vantage/services/symbol-onboarding.service.ts` — NEW

Pure resolution seam, AV-call injected:

```ts
export const SUPPORTED_SYMBOL_TYPES = ['Equity', 'ETF'] as const;

/** Exact-equality (case-insensitive) + matchScore === 1.0 — extracted from bulkImportSymbolsV2. */
export function strictMatchCandidates(symbol: string, candidates: SvtAvSymbolMatch[]): SvtAvSymbolMatch[]

/** Prefer region === 'United States'; returns input when the filter would empty the set. */
export function preferUSRegion(matches: SvtAvSymbolMatch[]): SvtAvSymbolMatch[]

export type OnboardingResolution =
  | { ok: true; avFields: AvSymbol }
  | { ok: false; reason: SymbolAddedFailureReason; detail?: string };

export async function resolveSymbolOnboarding(
  symbol: string,
  deps: { search: (keywords: string) => Promise<SvtAvSymbolMatch[]> },
): Promise<OnboardingResolution>
```

`resolveSymbolOnboarding`: `search` → `strictMatchCandidates` → 0 matches → `SYMBOL_NOT_FOUND`; >1 → `preferUSRegion` → still >1 → `AMBIGUOUS_MATCH`; exactly 1 → `type` ∉ `SUPPORTED_SYMBOL_TYPES` → `UNSUPPORTED_TYPE` (detail carries observed type); else `{ok:true, avFields}` mapped to the `AvSymbol` doc-field shape.

### 4. `v2/alpha-vantage/bulk-import/bulk-import-symbols.function.ts` — modified

Replace the inline `strictMatches` filter (lines ~218–223) with `strictMatchCandidates`. **No `preferUSRegion`** — bulk import keeps its exact multi-match → `QUEUED_PENDING_NO_STRICT_MATCH` semantics. Everything else untouched.

### 5. `v2/alpha-vantage/triggers/on-symbol-added.core.ts` — NEW + `.function.ts` — modified

Split per the `.core`/`.function` convention: `.function.ts` keeps `onDocumentCreated` + dep wiring (`ensureIntervalData`, `ensureCompanyOverview`, taskQueue, publish, Firestore writes); `.core.ts` exports `onSymbolAddedCore(symbol, data, deps)` holding the decision logic so tests drive it without triggers.

Core changes vs today:

- **Search-if-unhydrated:** `data[TRACKED_SYMBOL_V2_FIELDS.TYPE] === undefined` → `resolveSymbolOnboarding`. Failure → write `{_onboardingStatus:'onboarding_failed', _onboardingFailedAt, _onboardingFailureReason: reason, _isActive:false, _lastUpdated}` + publish `{status:'failed', failureReason: reason, availableIntervals:[], source}` → return. Success → merge `avFields` onto the doc, continue with the hydrated `type` for the `requiresOverview` branch.
- **`pending` dead-end fix:** the existing `else` (D/W/M not all-ok) writes `onboarding_failed` + `_isActive:false` + `_onboardingFailedAt` + `_onboardingFailureReason:'BACKFILL_FAILED'` (detail: which intervals failed) and publishes `{status:'failed', failureReason:'BACKFILL_FAILED'}` — replacing the current `PENDING` write that strands symbols with no publish.
- **`source` pass-through:** both `ready` payloads (equity-overview-ok and non-equity) include `source: data._source` when present.

### 6. `v2/alpha-vantage/tasks/company-overview-onboarding.task.ts` — modified

- `publishReadyNotification(symbol, companyInfoAvailable)` reads the tracked doc's `_source` and includes `source` in the payload.
- **Max-attempts branch:** keep the `onboarding_failed` doc write (ops record of the overview leg) and additionally publish `{status:'ready', companyInfoAvailable:false, source?}` — the symbol is usable (D/W/M done); per PRD this mirrors the non-equity publish shape.
- **Superseded-doc guard:** the enqueue payload gains `docCreatedAtMs` (millis of `_createdAt` at enqueue time, carried through re-enqueues). On dispatch, if `doc._createdAt.toMillis() !== payload.docCreatedAtMs` → the doc was deleted+recreated under a new enrollment → drop the task (the new `onSymbolAdded` run owns the overview leg). Without this, a stale retry could stamp `READY` + publish `ready` on a recreated doc still mid-backfill.

### 7. `v2/partner/add-tracked-symbol.core.ts` + `-partner.ts` — NEW

Shell: `onRequest` + `withCors`, OPTIONS→204, POST-only→405, `authenticateRequestEither`, secrets `[allowedServiceAccounts, expectedGoogleAudience]` — **no `ALPHAVANTAGE_API_KEY`** (zero AV calls in-request). `memory:'256MiB'`, `timeoutSeconds:30`, `maxInstances:10`.

Request: `{symbol: string, source?: string}`. `symbol` must match `/^[A-Z0-9.\-]{1,20}$/i` → else `400 INVALID_SYMBOL`. `source` optional string, `>128` chars → `400 INVALID_SOURCE` (new code, flagged to ST). Unknown body fields ignored.

Core: `addTrackedSymbolCore({symbol, source}, deps)` → `{httpStatus, body}` — doc-state matrix **evaluated in this order** (a failed doc is also `_isActive:false`; status check must come first or failed docs take the REACTIVATED path and never retry):

| Doc state | Action | Response |
|---|---|---|
| `_onboardingStatus` ∈ {`pending`, `onboarding_failed`} | delete + create minimal doc | `202 ACCEPTED` |
| `_isActive === true` (status `ready`/`price_data_ready`/absent) | none | `200 ALREADY_TRACKED` |
| `_isActive === false` | `_isActive:true`, `_lastUpdated` | `200 REACTIVATED` |
| no doc | `docRef.create()` minimal doc | `202 ACCEPTED` |

`price_data_ready` sits in `ALREADY_TRACKED` deliberately — the overview retry task is in-flight and will publish; recreating would orphan it. Concurrent-new-add race: `docRef.create()` throws `AlreadyExists` → the loser returns `202 ACCEPTED` (the winner's doc + trigger already exist — exactly one doc results, per US-4).

Minimal doc: `{symbol, _isActive:true, _createdAt, _lastUpdated}` + `withOptionsFlagDefaults(doc, undefined)` (yields `optionsEnabled:false`, `optionsEnabledHistory:[]`) + `_source` when supplied. No AV fields — that's the trigger's signal.

Response envelope mirrors `tracked-symbols-partner.ts`: `{ok, symbol, status, error?, code?, timestamp}`. 5xx `INTERNAL_ERROR` on unexpected throw.

### 8. `functions/src/index.ts` — modified

`export { partnerAddTrackedSymbolV2 } from './v2/partner/add-tracked-symbol-partner';` in the partner section.

## Contracts

**`partner-symbol-added` v1 (extended — ST must ack):** `status: 'ready' | 'failed'`; `failureReason` ∈ `SYMBOL_NOT_FOUND | UNSUPPORTED_TYPE | AMBIGUOUS_MATCH | BACKFILL_FAILED` (required on `failed`); `availableIntervals` empty on `failed`; `source?: string` pass-through; message attribute `status` now carries `ready`/`failed`. Failure publishes are single-symbol (`symbols:[symbol]`).

**Endpoint response:** `{ok:true, symbol, status: ACCEPTED|ALREADY_TRACKED|REACTIVATED, timestamp}` (2xx); `{ok:false, error, code: INVALID_SYMBOL|INVALID_SOURCE|METHOD_NOT_ALLOWED|INTERNAL_ERROR, timestamp}` (4xx/5xx).

**Doc fields:** `_source` (string, enrollment attribution); `_onboardingFailureReason` reused for all failure classes (search reason code + interval detail); `_isActive:false` on `failed` outcomes only — the overview-max-attempts ready publish leaves `_isActive:true`.

## Decisions

- **Trigger-side validation (search-if-unhydrated), not endpoint-side** — `type` absence is the discriminator; preserves hydrated-caller behavior byte-for-byte, one AV call per symbol, no AV secret on the endpoint. Rejected: in-request SYMBOL_SEARCH (couples enrollment to AV availability).
- **Doc-state matrix orders status-check before `_isActive`** — `onboarding_failed` docs are also inactive; first-match ordering gives them the recreate path, not REACTIVATED.
- **`price_data_ready` → `ALREADY_TRACKED`** — overview task is in-flight; recreating would orphan it. Mitigated further by the `docCreatedAtMs` supersede guard.
- **`failed` publish for D/W/M failure** — fixes the pre-existing `pending` dead-end (doc never resolved, no publish). Applies to all entry paths, not just partner.
- **Overview max-attempts → `ready` + `companyInfoAvailable:false`, doc stays `onboarding_failed`** — symbol usable without fundamentals; doc status remains the ops record. No `_isActive:false`.
- **`docCreatedAtMs` guard in the retry task** — cheap insurance against stale-task writes on recreated docs, now that delete+recreate is a first-class flow.
- **bulkImport refactor limited to `strictMatchCandidates`** — no US tiebreak there; `QUEUED_PENDING_NO_STRICT_MATCH` semantics preserved.
- **`INVALID_SOURCE` for oversized `source`** — explicit reject rather than silent truncation (machine-readable rejects are the feature).

## Sequence / phases

1. **Contract foundations** — shared `_source` field + publish schema extension + validator tests. (no blockers)
2. **Onboarding service** — `strictMatchCandidates`, `preferUSRegion`, `resolveSymbolOnboarding`, `SUPPORTED_SYMBOL_TYPES`; bulkImport refactor. (no blockers; can parallel Phase 1)
3. **Trigger + overview task** — `.core` extraction, search-if-unhydrated, failure publishes, `_source` pass-through, max-attempts publish, supersede guard. (blocked by 1 + 2)
4. **Endpoint** — core + shell + `index.ts` export + tests. (blocked by 1)
5. **Deploy + partner comms** — deploy per `.devin/workflows/deploy-partner-endpoint.md` (audience secret, `run.invoker` grants, lowercase Cloud Run names), verify script, ST contract note (`docs/partner/add-tracked-symbol-endpoint.md`). (blocked by 4)

## Prior art / regression

- **Endpoint shell:** `tracked-symbols-partner.ts` (envelope, auth, OPTIONS/405) — imitate exactly.
- **Core/function split:** `set-options-enabled` + `symbol-ready` under `functions/tests/v2/symbol-flags/` — the test-seam precedent for both new cores.
- **Strict match:** `bulk-import-symbols.function.ts` lines ~218–223 — the extracted rule; bulkImport behavior must stay regression-identical (auto-accept on exactly-1, queue otherwise, no US preference).
- **Publish seam:** `publishSymbolAddedBatch` + `validateSymbolAddedPayload` — single funnel, attribute routing comes free.
- **Regression watch:** `onSymbolAdded` hydrated-doc path must be byte-for-byte equivalent (interval options, health-metric records, overview gating via `isEquitySymbol`, enqueue payload gains `docCreatedAtMs` — additive only). Overview-task success path unchanged except `source` in payload.

## Verify relay

- `npm run build:shared` (after shared edits), `cd functions && npx jest --clearCache` if stale-cache type errors.
- `cd functions && npx tsc --noEmit` — clean.
- `cd functions && npx jest` — full suite green; new specs per TEST doc.
- Verify script (`functions/scripts/verify/partner-277-add-endpoint.ts`, mutating — manual): deployed endpoint — 401 no auth → 400 malformed → `ACCEPTED` real ETF ticker → doc+publish observed → re-add `ALREADY_TRACKED` → cleanup (deactivate doc). Requires ST SA creds + deploy.
- Post-deploy: `.devin/workflows/deploy-partner-endpoint.md` — audience secret version, `run.invoker` grants on lowercase Cloud Run service, Eventarc subscription check.

## Risks / open seams

- **Dead-doc accumulation:** repeated adds of unresolvable symbols pile up `onboarding_failed` + `_isActive:false` docs — invisible to `activeOnly:true` lists; acceptable, noted for ops.
- **Publish-on-recreate overlap:** a `ready` publish from the new run could land before a stale failure publish from the prior run resolves at ST — Eventarc ordering isn't guaranteed; ST merges by record state, tolerable.
- **`_source` on legacy re-add:** recreate keeps only the request's `source` — prior doc's `_source` is not carried (new enrollment = new attribution).
- **Pre-existing `pending`-stuck symbols** stay stuck (out of scope — separate repair task); only *new* creates/fixes get the terminal treatment.
- **`AMBIGUOUS_MATCH` observability:** rare; `detail` carries surviving candidate count for ops forensics.
