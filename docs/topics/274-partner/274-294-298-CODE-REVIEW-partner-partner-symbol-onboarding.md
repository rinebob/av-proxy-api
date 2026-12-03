**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** (review gate — see QA issue)  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Task:** #298  
**Domain:** PARTNER  
**Type:** CODE-REVIEW  
**Status:** Complete  
**Created:** 2026-12-03  
**Last Updated:** 2026-12-03  

# Code Review — BE: onSymbolAdded core — search-if-unhydrated + failure publishes (#298)

## Scope under review
- `functions/src/v2/alpha-vantage/triggers/on-symbol-added.core.ts` (new, ~290 lines) — `onSymbolAddedCore(symbol, data, deps)` decision matrix; 8 injected seams
- `functions/src/v2/alpha-vantage/triggers/on-symbol-added.function.ts` (rewritten, ~180 lines) — `onDocumentCreated` shell + `ensureIntervalData`/`ensureCompanyOverview` AV-fetch seams + dep wiring
- `functions/tests/v2/alpha-vantage/on-symbol-added.test.ts` (new — 27 tests)
- `functions/tests/v2/partner/symbol-added.publisher.test.ts` (new — 5 tests; lands the `failed`-attribute assertion deferred from the #295 review)

## Pass sequence
- **First pass** — three axes in parallel: Standards **1 hard violation** (duplicated `EnsureIntervalOptions`) + `opts:any` nit, rest conformant; Spec **all ACs met**, 1 missed requirement (deferred publisher `failed`-attribute assertion) + edge risks; Thermo-nuclear **1 CRITICAL + 2 MAJOR** + minors.
- **Fix round** — all critical/major + every actionable minor fixed in place; each pin gets a spec test (see Findings disposition).
- **Second pass** — 32/32 focused tests green, `tsc --noEmit` clean, full suite **1532/1532**. All findings dispositioned; none left unreviewed.
- **Convergence: PASS** — no scope creep; every failure class is now terminal + published; hydrated-path regression pinned (search seam never invoked).

## Axis reports

### Standards (sub-agent)
- **Hard:** `EnsureIntervalOptions` duplicated verbatim in shell + core → shell now imports the core's exported type. `opts: any` in the spec → `EnsureIntervalOptions`. **Fixed.**
- **Contract baseline:** `handler.fetch({ keywords })` matches `bulk-import-symbols.function.ts` exactly; `Array.isArray(result) ? ... : []` correctly defends against `AvSymbolSearchHandler.fetch`'s lying return annotation (declared `ApiResponse<SvtAvSymbolMatch[]>`, actually returns the bare array — flagged as a pre-existing defect on the handler, not this call site). Firestore paths even-segment; secrets only via trigger options; `FieldValue` imported from `firebase-admin/firestore` (pure sentinel — keeps `firebase-admin-init` out of the unit-test graph).
- **Test conventions:** no `as never`/type-erased fixtures, real asserts, no setTimeout async; `{ toMillis }` Timestamp fakes honest.
- Judgement calls noted and accepted: `OnSymbolAddedDoc` index-signature (matches untyped Firestore snapshot reality; all reads now `typeof`-narrowed), `reason:detail` composite in `_onboardingFailureReason` (deliberate contract, pinned by test).

### Spec (sub-agent)
- All 7 ACs verified met against IMPL §5 + TEST-doc rows + `validateSymbolAddedPayload` constraints.
- **Missed requirement:** TEST doc line 37's "`status` lands in message attributes for both `ready` and `failed`" — deferred to this task by the #295 review and absent. **Fixed** via the new `symbol-added.publisher.test.ts` (mocks `pubsub-message.publisher`; asserts `status`+`version` attrs for both states, caller-attr merge, invalid-payload throw, empty-symbols no-op).
- Edge risks raised → dispositioned under Thermo-nuclear findings below (search throw, `type:null`/`''`, `source:''`, `docCreatedAtMs:0`).
- No scope creep.

### Thermo-nuclear (Dr. Reed sub-agent)

| Severity | Finding | Disposition |
|---|---|---|
| **Critical** | `resolveOnboarding` **throw** propagated → unhydrated doc stranded with no status/publish (the `pending` dead-end one seam up; no `retry` configured on the trigger) | **Fixed** — catch → `onboarding_failed` + `BACKFILL_FAILED:symbol-search: <msg>` doc reason + `failed`/`BACKFILL_FAILED` publish. Terminal + loud, consistent with the design (partner re-drives the enrollment). Alternative considered: `retry:true` on the trigger — rejected: it re-runs all interval fetches per redelivery and still strands after event retention |
| **Major** | Swallowed enqueue failure → doc stuck `price_data_ready` forever; the endpoint reads that as ALREADY_TRACKED → symbol silently never completes | **Fixed** — enqueue failure now demotes to `onboarding_failed` + `BACKFILL_FAILED:overview-enqueue: <msg>` + `failed` publish. END-log `state=` corrected to `onboarding_failed` on demotion |
| **Major** | `docCreatedAtMs: 0` (absent `_createdAt`) contract unspecified — #299 would have discovered the ambiguity | **Fixed** — contract pinned in the core header: `0` = "epoch unknown" → task must treat unverifiable comparison as **not superseded** (a redundant overview leg beats a silently dropped one). Test added; verified all create paths stamp `_createdAt` (endpoint, bulk-import, `saveTrackedSymbol`) — only pre-existing legacy docs can lack it |
| Minor | `type:null`/`''`/non-string bypassed the `=== undefined` search gate → treated as hydrated non-equity | **Fixed** — hydration check is now truthy-string; malformed types take the search path |
| Minor | `_source:''`/whitespace → validator rejects the publish → silent divergence | **Fixed** — empty/whitespace `_source` treated as absent (key omitted) |
| Minor | `OnSymbolAddedDoc` index-signature + unchecked `as` casts | **Fixed** — `type`/`_source` reads are `typeof`-narrowed; `AvSymbol.type` is non-optional so `isEquitySymbol` sees a real string |
| Minor | `logger` dep buys nothing vs `console` | **Accepted** — keeps specs silent without console spam; consistent with sibling core convention |
| Nit | Duplicated `EnsureIntervalOptions`; duplicated ready branch; duplicated source-ternary | **All fixed** (shell imports core type; ready branch collapsed to one `requiresOverview`-parameterized write+publish; `...(source !== undefined ? {source} : {})` shorthand in both builders) |

## Regression watch
- Hydrated path byte-for-byte pin: `calls.resolves === []` asserted on both hydrated success and hydrated failure paths; same Promise.all order/options, same doc-write shapes, same publish shapes (plus `source`).
- Legacy docs lacking `_createdAt` → `docCreatedAtMs: 0` → #299's guard must treat as not-superseded (pinned in core JSDoc).

## Test results
- Focused: `on-symbol-added.test.ts` 27 + `symbol-added.publisher.test.ts` 5 — **32/32**
- `npx tsc --noEmit` — clean
- Full suite — **1532/1532** (126 suites)

## Verdict: **PASS**
