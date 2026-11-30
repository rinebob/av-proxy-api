**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** #277  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Domain:** PARTNER  
**Type:** TEST  
**Status:** Complete  
**Created:** 2026-11-29  
**Last Updated:** 2026-11-30  

# Test Plan — BE: Partner add-to-tracked endpoint + trigger-side validation

## Scope

BE Blueprint for Thread #275: the `partnerAddTrackedSymbolV2` endpoint, the `symbol-onboarding` service (strict match + allowlist + hydration), `onSymbolAdded` trigger changes (search-if-unhydrated, failure publishes, `_source` pass-through, `pending` dead-end fix), `company-overview-onboarding` task changes (max-attempts publish, supersede guard), the extended `SymbolAddedPayloadV1` contract, and the `bulkImportSymbolsV2` strict-match refactor. Covers Phases 1–4 of the IMPL; Phase 5's deployed smoke is the verify script.

## E2E User Journeys

No user-facing surface — the journeys are ST-backend ↔ SA over HTTPS + Pub/Sub, exercised post-deploy by the verify script and by ST's `promoteToTracked` flow:

- ST calls `POST partnerAddTrackedSymbolV2 {symbol, source:'manual-add'}` on an untracked equity → `202 ACCEPTED` → `tracked-symbols` doc appears in `partnerListTrackedSymbolsV2` → `partner-symbol-added` `status:'ready'` lands with `source:'manual-add'`, `companyInfoAvailable:true` (or the overview-task retry path).
- ST adds a symbol AV doesn't carry → `ACCEPTED` → seconds later `status:'failed'`, `failureReason:'SYMBOL_NOT_FOUND'` → doc `_isActive:false`, invisible to default list.
- ST re-adds an already-tracked symbol → `ALREADY_TRACKED`, no publish.
- ST re-adds a failed symbol → `ACCEPTED` (delete+recreate) → second `failed` or `ready` event resolves the new enrollment.

## Integration Tests

Service+deps integration through injected seams (no emulator):

- **`addTrackedSymbolCore`** with a mock Firestore doc handle: each matrix row end-to-end (read state → action → response shape); `create()` `AlreadyExists` → `ACCEPTED`; `withOptionsFlagDefaults` applied on create; `_source` written only when supplied.
- **`resolveSymbolOnboarding`** with a mock `search` dep: full result-union coverage including the `preferUSRegion` tiebreak and allowlist order (strict match → tiebreak → type check).
- **`onSymbolAddedCore`** with mocked `ensureInterval`/`ensureOverview`/`enqueue`/`publish`/`resolveOnboarding`/doc-writes: hydrated doc bypasses search entirely (search dep never invoked); unhydrated doc flows search → merge → backfill → publish; every failure class writes the right doc fields AND publishes the right payload.
- **Overview task** with mocked handler/queue/doc: success → `ready` + `source`; max-attempts → `ready` + `companyInfoAvailable:false` + `source` + doc `onboarding_failed`; `docCreatedAtMs` mismatch → early return, no writes, no publish.
- **`publishSymbolAddedBatch`** remains the single publish seam: assert `status` lands in message attributes for both `ready` and `failed`.

## Unit Tests

- **`strictMatchCandidates`:** case-insensitive symbol equality; `matchScore` string `'1.0000'` → number 1.0 accepted, `'0.9980'` rejected; non-string scores coerced; empty candidate list → empty result.
- **`preferUSRegion`:** single US + foreign strict matches → US survivor; all-foreign set → returns input unmodified (don't fabricate empty); single match → passthrough.
- **`validateSymbolAddedPayload`:** `status:'ready'` valid; `'failed'` without `failureReason` → throws; `'failed'` + valid reason + `availableIntervals:[]` → valid; `'ready'` + empty intervals → throws; `source` non-string → throws; unknown status → throws.
- **Endpoint format validation:** missing/empty/non-string `symbol` → `400 INVALID_SYMBOL`; `symbol` failing `/^[A-Z0-9.\-]{1,20}$/i` (e.g. `"BAD SYMBOL!"`, `""`, 21+ chars) → `400`; valid forms accepted (`NVDA`, `BRK.B`, `BF-B`, `RDS.A`); `source` >128 → `400 INVALID_SOURCE`; unknown body fields ignored.
- **Matrix ordering:** doc with `onboarding_failed` + `_isActive:false` takes the recreate branch (not REACTIVATED) — the first-match-order regression pin.

## Test Seams

- **Highest-confidence seam:** the two cores (`addTrackedSymbolCore`, `onSymbolAddedCore`) — every published contract (doc fields, response status, publish payload) is asserted at this level. The `.function.ts` shells stay thin enough to not need dedicated specs beyond compile.
- **Fast seams:** `strictMatchCandidates`, `preferUSRegion`, the schema validator — pure functions, table-driven cases.
- **Environment seam:** `functions/scripts/verify/partner-277-add-endpoint.ts` (mutating, manual) — deployed endpoint end-to-end incl. real OIDC + Eventarc delivery.

## Test data / fixtures

- **Strict-match fixtures (from real SYMBOL_SEARCH shapes):** equity `{"symbol":"NVDA","name":"NVIDIA Corp","type":"Equity","region":"United States","marketOpen":"09:30","marketClose":"16:00","timezone":"UTC-04","currency":"USD","matchScore":"1.0000"}`; ETF same shape `type:"ETF"`; mutual fund `type:"Mutual Fund"` (allowlist reject); ambiguous pair `{"symbol":"T", ...region:"United States"}` + `{"symbol":"T", ...region:"Toronto"}` (US pref resolves) vs `region:"Frankfurt"`/`"Toronto"` (still ambiguous → reject).
- **Doc fixtures:** minimal partner doc `{symbol,_isActive:true,_createdAt,_lastUpdated,optionsEnabled:false,optionsEnabledHistory:[],_source:'manual-add'}`; hydrated doc (full `AvSymbol` fields); `onboarding_failed` + `_isActive:false` doc; `price_data_ready` + `_isActive:true` doc.
- **Verify-script symbol:** a real liquid ETF (e.g. `XLF` — pass Strict Match, non-equity → no overview wait, fast `ready`) — confirmed untracked before the run.

## Existing Test Coverage

- `functions/tests/v2/symbol-flags/` — `.core`/`.function` split + mocked-deps convention (imitate).
- `optionable-probe.service.test.ts` — service-level pure testing style for `symbol-onboarding.service`.
- Existing schema-validator spec conventions under `functions/tests/v2/partner/`.
- **Gap this plan fills:** `onSymbolAdded` and `company-overview-onboarding.task` currently have **no specs** — the core extraction is what makes them testable at all; regression equivalence of the hydrated-doc path is asserted by tests written against today's observed behavior.

## Edge Cases

- Doc created then Strict Match fails → `onboarding_failed` + `_isActive:false` + `failed` publish (dead doc retained for retry path).
- `pending`/`onboarding_failed` re-add while an overview retry task is in-flight → recreated doc + `docCreatedAtMs` guard drops the stale task.
- `price_data_ready` re-add → `ALREADY_TRACKED` (in-flight task owns the publish).
- Concurrent new adds → exactly one doc, both callers `ACCEPTED`.
- `source` absent → publish carries no `source` key (SA-initiated shape unchanged).
- Non-equity (ETF) happy path → `ready` + `companyInfoAvailable:false`, no overview fetch attempted.
- D/W/M partial failure (1 of 3 intervals) → `BACKFILL_FAILED`, doc deactivated, `_onboardingFailureReason` names the failed leg.
- bulkImport multi-strict-match → still queues for review (no US tiebreak — regression pin).

## Verify relay

- `cd functions && npx jest` — full suite.
- `cd functions && npx jest functions/tests/v2/partner/add-tracked-symbol.test.ts functions/tests/v2/alpha-vantage/symbol-onboarding.service.test.ts functions/tests/v2/alpha-vantage/on-symbol-added.test.ts` — focused run during development.
- `npm run build:shared` then `cd functions && npx tsc --noEmit` after `shared/` edits (`npx jest --clearCache` on stale-type errors).
- `npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/partner-277-add-endpoint.ts` — post-deploy smoke (mutating; manual).
