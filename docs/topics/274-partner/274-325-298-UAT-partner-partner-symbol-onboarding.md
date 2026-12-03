**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** #325  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Task:** #298  
**Domain:** PARTNER  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-12-03  
**Last Updated:** 2026-12-03  

# UAT — BE: onSymbolAdded core — search-if-unhydrated + failure publishes (#298)

## Scope
The `onSymbolAdded` Firestore trigger split into a thin `onDocumentCreated` shell + `onSymbolAddedCore(symbol, data, deps)` with 8 injected seams. New behavior: docs lacking a usable `type` (endpoint-created minimal docs) resolve via AV SYMBOL_SEARCH before backfill; every failure class — search reject, search throw, D/W/M failure, retry-enqueue failure — terminally writes `onboarding_failed` + `_isActive:false` and publishes `status:'failed'` (the `pending` dead-end is gone); `ready`/`failed` payloads pass `_source` through; the overview-retry enqueue carries `docCreatedAtMs` for the #299 supersede guard.

Task acceptance criteria:
1. `.function.ts` is dep-wiring only; `onSymbolAddedCore` takes injectable deps
2. Doc with `type` present → search dep never invoked; D/W/M + overview flow unchanged
3. Unhydrated doc → search → merge → proceeds; each failure class → `onboarding_failed` + `_isActive:false` + matching `failed` publish
4. D/W/M failure → `onboarding_failed` + `_isActive:false` + `failed`/`BACKFILL_FAILED` publish (was `pending`)
5. `ready` payloads carry `source` when `_source` present; absent → key omitted entirely
6. Retry enqueue payload includes `docCreatedAtMs`
7. Core spec covers hydrated skip, unhydrated success + each reject class, D/W-M partial + full failure, source on/off

Review-round fixes also confirmed here: search-throw tombstone, enqueue-failure demotion, `type:null`/`''` hydration check, empty `_source` guard, `docCreatedAtMs:0` contract, publisher `failed`-attribute spec (deferred #295 item).

## Prerequisites
- Repo `av-proxy-api` on `prod`; `cd functions && npm run copy-shared` already run
- Local-only checks (jest, tsc) — trigger behavior is exercised through the injected-deps core spec, not an emulator
- Deployed Eventarc smoke is Phase-5 (task #300, `partner-277-add-endpoint.ts`)

## Getting to the feature
No route — backend trigger. Exercise via command line:
- Core spec: `cd functions && npx jest tests/v2/alpha-vantage/on-symbol-added.test.ts --coverage=false`
- Publisher spec: `npx jest tests/v2/partner/symbol-added.publisher.test.ts --coverage=false`
- Regression: `npx jest --coverage=false && npx tsc --noEmit`

## Automated evidence (executed this session)
- `on-symbol-added.test.ts` **27/27** + `symbol-added.publisher.test.ts` **5/5** (2026-12-03)
- Full jest suite: **1532/1532** (126 suites)
- `npx tsc --noEmit`: clean

## Scenarios

### S1 — Shell is dep-wiring only; core seam shape
- **Confirms:** AC1 — `on-symbol-added.function.ts` holds `onDocumentCreated` + `ensureIntervalData`/`ensureCompanyOverview` + the `OnSymbolAddedDeps` wiring (search → SYMBOL_SEARCH handler, enqueue → taskQueue, publish → `publishSymbolAddedBatch`, writes → `trackedRef.set(..., {merge:true})`); all decision logic in `onSymbolAddedCore`
- **Steps:** source inspection + tsc
- **Expected:** no decision branches in shell beyond the `!symbolData` guard
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — shell is pure wiring; compiles clean

### S2 — Hydrated doc: legacy path byte-for-byte
- **Confirms:** AC2 — `type` present → `resolveOnboarding` never invoked (`calls.resolves === []` on success AND failure paths); same Promise.all order/options (D full / W+M skipIfParentExists); same doc writes (READY+`_readyAt`, `price_data_ready`, symbol-data doc); same publish shapes; equity+overview-fail → `PRICE_DATA_READY` + enqueue, non-equity → `companyInfoAvailable:false`
- **Steps:** spec `hydrated doc (legacy path)` describe — 7 tests
- **Expected:** all pins hold
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 7/7

### S3 — Unhydrated doc: resolution success → merge → onboard
- **Confirms:** AC3 (success leg) — `avFields` merged onto doc (first `setTrackedDoc` call), then onboarding continues with hydrated type (equity → overview fetched → READY + `ready`/`companyInfoAvailable:true` publish)
- **Steps:** spec `resolution success` test
- **Expected:** merge → D/W/M → READY + publish
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED

### S4 — Unhydrated doc: every reject class terminates correctly
- **Confirms:** AC3 (failure legs) — `SYMBOL_NOT_FOUND` / `UNSUPPORTED_TYPE` (detail lands: `UNSUPPORTED_TYPE:Mutual Fund`) / `AMBIGUOUS_MATCH` → `onboarding_failed` + `_isActive:false` + `_onboardingFailedAt` + `_onboardingFailureReason` + `failed` publish with matching `failureReason` + `availableIntervals:[]`; no backfill work attempted
- **Steps:** spec reject-class `it.each` + detail-pin tests — 4 tests
- **Expected:** terminal doc write + publish per class; zero interval/overview/enqueue calls
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 4/4

### S5 — Search throw → terminal failure (review fix)
- **Confirms:** post-review fix — `resolveOnboarding` throwing (AV transport) → `onboarding_failed` + `BACKFILL_FAILED:symbol-search: <msg>` + `failed`/`BACKFILL_FAILED` publish; doc cannot strand
- **Steps:** spec `resolveOnboarding THROWS` test
- **Expected:** tombstone + publish, no throw escapes
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED

### S6 — D/W/M failure → BACKFILL_FAILED (pending dead-end fix)
- **Confirms:** AC4 — daily-only / weekly-only / monthly-only / all-three failures → `onboarding_failed` + `_isActive:false` + `_onboardingFailureReason:BACKFILL_FAILED:<failed-intervals>` + `failed`/`BACKFILL_FAILED` publish; no `pending` write, no symbol-data doc, no enqueue
- **Steps:** spec `pending fix` `it.each` — 4 combos + source-passthrough test
- **Expected:** terminal+published for each combo
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 5/5

### S7 — Enqueue failure cannot strand price_data_ready (review fix)
- **Confirms:** post-review fix — `PRICE_DATA_READY` written, enqueue throws → demoted to `onboarding_failed` + `BACKFILL_FAILED:overview-enqueue` + `failed` publish
- **Steps:** spec `enqueue failure` test
- **Expected:** PRICE_DATA_READY set first, then terminal demotion + publish
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED

### S8 — `source` pass-through + omission
- **Confirms:** AC5 — `_source` present → `source` on ready AND failed publishes; absent/empty/whitespace → key omitted entirely (`not.toHaveProperty('source')`)
- **Steps:** spec source tests across ready/failed-resolution/failed-backfill + `it.each(['','   '])` — 5 tests
- **Expected:** pass-through when real, omission otherwise
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 5/5

### S9 — `docCreatedAtMs` enqueue contract
- **Confirms:** AC6 — enqueue `{symbol, attempt:1, docCreatedAtMs}` from `_createdAt.toMillis()` (hydrated + unhydrated); absent `_createdAt` → `0` (= epoch unknown; #299 treats unverifiable as NOT superseded — pinned in core JSDoc)
- **Steps:** spec enqueue tests — 3
- **Expected:** millis carried; `0` on absent
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 3/3

### S10 — Publisher `status` in message attributes (deferred #295 item)
- **Confirms:** TEST-doc line 37 — `status` lands in Pub/Sub attributes for `ready` AND `failed`; caller attrs merge; invalid payload throws pre-publish; empty symbols → no-op
- **Steps:** `symbol-added.publisher.test.ts` — 5 tests
- **Expected:** attribute contract pinned for both states
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 5/5

### S11 — Edge: `type:null`/`''`/`42` counts as unhydrated
- **Confirms:** post-review fix — malformed `type` takes the search path instead of silently onboarding as non-equity
- **Steps:** spec `type=%j` `it.each` — 3 tests
- **Expected:** `resolveOnboarding` invoked for each
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 3/3

### S12 — Regression
- **Confirms:** no neighboring breakage — other triggers, publishers, partner endpoints, shared tests untouched
- **Steps:** `npx jest --coverage=false` + `npx tsc --noEmit`
- **Expected:** suite green, tsc clean
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 1532/1532, tsc clean

## Manual UI/UX refinement pass
- Not applicable — no user-facing surface
- **Result:** ☒ N/A

## Findings
From code review — all resolved in place (see CODE-REVIEW doc):
- CRITICAL search-throw strand → tombstone + publish (S5)
- MAJOR enqueue-failure `price_data_ready` strand → demotion + publish (S7)
- MAJOR `docCreatedAtMs:0` contract unspecified → JSDoc pin + test (S9)
- Minors: `type:null`/`''` hydration check, `_source:''` guard, `EnsureIntervalOptions` dedup, ready-branch collapse
- Spec gap: deferred publisher `failed`-attribute assertion → new publisher spec (S10)

## Traceability
| Acceptance criterion | Scenario |
|---|---|
| AC1 dep-wiring shell | S1 |
| AC2 hydrated skip + unchanged flow | S2 |
| AC3 unhydrated success + each reject class | S3, S4, S5 |
| AC4 D/W/M failure → BACKFILL_FAILED | S6 |
| AC5 source pass-through / omission | S8 |
| AC6 docCreatedAtMs | S9 |
| AC7 spec coverage | all of the above (S2–S11) |
| Review-fix confirmations | S5, S7, S9, S10, S11 |

## Regression / smoke
- `npx jest` — 1532/1532 (126 suites): all trigger, publisher, schema, onboarding-service, endpoint, and neighboring specs green
- `npx tsc --noEmit` — clean

## Verdict
**PASS** — every scenario green on first execution; zero findings remaining.

## Results log
- 2026-12-03 — S1–S12 all PASS. Evidence: focused specs 27+5, suite 1532/1532, tsc clean.
