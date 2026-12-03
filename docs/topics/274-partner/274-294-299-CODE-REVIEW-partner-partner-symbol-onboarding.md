**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** (review gate — see QA issue)  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Task:** #299  
**Domain:** PARTNER  
**Type:** CODE-REVIEW  
**Status:** Complete  
**Created:** 2026-12-04  
**Last Updated:** 2026-12-04  

# Code Review — BE: overview-onboarding task — max-attempts publish + supersede guard (#299)

## Scope under review
- `functions/src/v2/alpha-vantage/tasks/company-overview-onboarding.core.ts` (new, ~190 lines) — `companyOverviewOnboardingCore(payload, deps)`; injected seams: fetchOverview / getTrackedDoc / setTrackedDoc / publish / enqueue / logger
- `functions/src/v2/alpha-vantage/tasks/company-overview-onboarding.task.ts` (rewritten, ~117 lines) — thin `onTaskDispatched` shell (fetch+health-metric seam, dep wiring, `retryConfig.maxAttempts` 1→5)
- `functions/src/v2/partner/symbol-added-payloads.ts` (new) — shared `symbolAddedReadyPayload`/`symbolAddedFailedPayload`/`symbolAddedDocSource` consumed by both producer cores
- `functions/src/v2/alpha-vantage/triggers/on-symbol-added.core.ts` (refactor — local payload builders + `toMillis` replaced by shared module + `timestampToMillis`)
- `functions/src/v2/common/firestore/firestore-like.ts` (+`timestampToMillis` helper)
- `functions/tests/v2/alpha-vantage/tasks/company-overview-onboarding.test.ts` (new — 20 tests)

## Pass sequence
- **First pass** — three axes in parallel: Standards **1 hard violation** (missing JSDoc on helpers) + duplication judgement call; Spec **all ACs met**, 2 real defects (exists-resurrect, publish-in-retryable-try); Thermo-nuclear **2 CRITICAL + 2 MAJOR** + minors.
- **Fix round** — all critical/major + actionable minors fixed in place; each pin gets a spec test.
- **Second pass** — all three axes re-verified and returned **PASS**; residual nits (alias consts, non-singleton retry chains) fixed/documented.
- **Convergence: PASS** — 42/42 focused tests green, `tsc --noEmit` clean for change-set (20 pre-existing foreign errors in the #307 session's `api-audit-307-partner-migration.ts` WIP — out of scope), full suite **1594/1594**.

## Axis reports

### Standards (sub-agent)
- **Hard:** missing JSDoc on `readyPayload`/`docSource` helpers → **fixed** via extraction to `symbol-added-payloads.ts` (fully JSDoc'd).
- **Duplicated Code:** payload builders + `_source` extraction verbatim across both cores → **fixed** — shared module; drift risk (validator-sensitive `source`-omission rule) eliminated.
- **betterLogger merge:** `{...baseLogFor(symbol), ...(meta as BetterLogPayload)}` judged idiomatic for this repo (same literal-cast convention as `av-refresh-manager` et al).
- Post-ship edit of `on-symbol-added.core.ts` judged acceptable scope — pure rename/extract, required to give both cores the same guard semantics.

### Spec (sub-agent)
- All ACs verified against IMPL §6 + TEST-doc rows + `validateSymbolAddedPayload` constraints: success → `ready`+`source`; attempt ≥5 → `onboarding_failed` doc write + `ready`/`companyInfoAvailable:false` publish, `_isActive` untouched; `docCreatedAtMs` mismatch → drop; re-enqueue preserves ms; spec covers all required cells.
- **`doc.exists===false` resurrect gap** → **fixed** (see Critical table).
- **Publish inside retryable `try`** → **fixed** — `safePublish` swallow, consistent with the trigger core's doc-is-truth/publish-best-effort convention.
- Guard ordering verified correct (supersede-first handles recreated-ready and recreated-`price_data_ready`).

### Thermo-nuclear (Dr. Reed sub-agent)

| Severity | Finding | Disposition |
|---|---|---|
| **Critical** | `doc.exists===false` (delete+recreate gap, or plain delete) → guards pass on `undefined` data → `setTrackedDoc(merge)` **resurrects a skeletal zombie doc** the endpoint resolves as tracked-with-no-backfill (or corrupts the recreated doc by marking a new enrollment `ready` before D/W/M backfill). Test fake couldn't even express `exists:false` | **Fixed** — `!doc.exists` early return before all guards; fake now mirrors Firestore (`exists:false → data()→undefined`); test pins zero side-effects |
| **Critical** | `retryConfig.maxAttempts:1` made the core's "throw → Cloud Tasks retries" comment false — enqueue-failure rethrow permanently stranded the doc at `price_data_ready` (endpoint reads it as ALREADY_TRACKED forever). Inherited defect, same class as #298's enqueue fix | **Fixed** — `maxAttempts` 1→5 with honest comment; dispatch retry re-runs the idempotent core safely |
| **Major** | Publish inside the retryable `try`: READY-write commits + publish throws → catch re-enqueues → next dispatch hits already-ready early return → **`ready` never published, silent strand** | **Fixed** — `safePublish` swallows post-write publish failures (logged); also covers the max-attempts publish. Matches the trigger core's established convention |
| **Major** | Stale-`ready` race window: dispatch landing between endpoint read and delete+recreate commit proceeds on the old doc → premature `ready` on a doc about to be deleted | **Dispositioned** — non-transactional window, cannot fully close; documented in the header as a contract tolerance (the new enrollment re-publishes the authoritative `ready`; worst case is a premature duplicate) |
| Minor | `_onboardingFailureReason` bare AV error vs `REASON:detail` convention | **Fixed** — `OVERVIEW_FAILED:<msg>` prefix |
| Minor | `readyPayload`/`docSource` duplicated across cores | **Fixed** — `symbol-added-payloads.ts` |
| Nit | `docCreatedAtMs` optional vs required | **Fixed** — required in the type; `?? 0` runtime tolerance retained for pre-deploy in-flight tasks |

## Residual nits (accepted)
- Lost-ACK retry fork can run two parallel retry chains at the same attempt — bounded by `MAX_OVERVIEW_ONBOARDING_ATTEMPTS` + terminal guards; worst case a duplicate overview fetch. Documented in the core header.
- `attempt = 1` destructure default is defensive-dead-code (typed required) — harmless, same class as `docCreatedAtMs ?? 0` runtime tolerance.

## Verdict
**PASS** — all critical/major findings fixed and pinned by tests; residual items documented. Ready for QA.
