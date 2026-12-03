**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** #329  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Task:** #299  
**Domain:** PARTNER  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-12-04  
**Last Updated:** 2026-12-04  

# UAT — BE: overview-onboarding task — max-attempts publish + supersede guard (#299)

## Scope
The `processCompanyOverviewOnboardingTask` Cloud Task worker split into a thin `onTaskDispatched` shell + `companyOverviewOnboardingCore(payload, deps)` with 6 injected seams. New behavior: `_source` pass-through on every publish; at max attempts the doc records `onboarding_failed` (ops truth) while the partner still receives `ready`+`companyInfoAvailable:false` (symbol is usable — D/W/M complete); a `docCreatedAtMs` supersede guard drops tasks belonging to a superseded enrollment; `doc.exists===false` drops (no zombie resurrection); publish failures are swallowed post-write (`safePublish`); `retryConfig.maxAttempts` 1→5; shared `symbol-added-payloads.ts` consumed by both producer cores.

Task acceptance criteria:
1. `.task.ts` is dep-wiring only; `companyOverviewOnboardingCore` takes injectable deps
2. Success → `ready` publish + `source` from `_source` (omitted when absent/empty)
3. attempt ≥5 → `onboarding_failed` doc write (reason preserved) AND `ready`+`companyInfoAvailable:false`+`source` publish; `_isActive` untouched
4. `docCreatedAtMs` mismatch → early return, zero writes, zero publish
5. Re-enqueue preserves `docCreatedAtMs`
6. Spec covers success+source / max-attempts shape / supersede drop / already-ready early return

Review-round fixes also confirmed here: `exists:false` drop, `safePublish`, `maxAttempts:5`, `OVERVIEW_FAILED:` reason prefix, shared payloads module, `docCreatedAtMs` required-in-type with `?? 0` runtime tolerance.

## Prerequisites
- Repo `av-proxy-api` on `prod`; `cd functions && npm run copy-shared` already run
- Local-only checks (jest, tsc) — the worker is exercised through the injected-deps core spec, not an emulator
- Deployed Cloud Tasks smoke is Phase-5 (task #300, `partner-277-add-endpoint.ts`)

## Getting to the feature
No route — backend task worker. Exercise via command line:
- Core spec: `cd functions && npx jest tests/v2/alpha-vantage/tasks/company-overview-onboarding.test.ts --coverage=false`
- Trigger-core refactor regression: `npx jest tests/v2/alpha-vantage/on-symbol-added.test.ts tests/v2/partner/symbol-added.publisher.test.ts --coverage=false`
- Full regression: `npx jest --coverage=false && npx tsc --noEmit`

## Automated evidence (executed this session)
- `company-overview-onboarding.test.ts` **16/16** (2026-12-04)
- `on-symbol-added.test.ts` + `symbol-added.publisher.test.ts` **32/32** — trigger-core refactor is behavior-identical
- Full jest suite: **1594/1594** (130 suites)
- `npx tsc --noEmit`: **0 errors** in the change-set (20 pre-existing errors in the foreign #307 session's `api-audit-307-partner-migration.ts` WIP — out of scope)

## Scenarios

### S1 — Shell is dep-wiring only; core seam shape
- **Confirms:** AC1 — `company-overview-onboarding.task.ts` holds `onTaskDispatched` + `ensureCompanyOverview` (fetch + health-metric seam) + `CompanyOverviewOnboardingDeps` wiring; all decision logic in `companyOverviewOnboardingCore`
- **Steps:** source inspection + tsc
- **Expected:** no decision branches in shell; `retryConfig.maxAttempts:5` with honest comment
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — shell is pure wiring; compiles clean

### S2 — Success path: READY + ready publish + source
- **Confirms:** AC2 — fetch ok → `setTrackedDoc` `{READY, _readyAt}` → `ready`/`companyInfoAvailable:true`/`source:'partner-x'` publish; `source` omitted entirely when `_source` absent or whitespace
- **Steps:** spec `success` tests (3)
- **Expected:** doc write then publish; validator-safe payloads
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 3/3

### S3 — Max attempts: ops truth + partner contract diverge correctly
- **Confirms:** AC3 — `attempt:5` + fetch fail → doc `onboarding_failed` + `_onboardingFailedAt` + `_onboardingFailureReason:OVERVIEW_FAILED:<msg>` (fetch-throw variant pins real AV message) AND `ready`/`companyInfoAvailable:false`/`source` publish; `_isActive` never in the write; no re-enqueue
- **Steps:** spec `max attempts` tests (3)
- **Expected:** terminal doc write + ready-without-fundamentals publish; `enqueues === []`
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 3/3

### S4 — Supersede guard: recreated doc drops the old task
- **Confirms:** AC4 — doc `_createdAt` ≠ payload `docCreatedAtMs` → early return; zero fetch/write/publish/enqueue; `docCreatedAtMs:0` or absent-`_createdAt` → "unverifiable → run" (contract pinned with #298)
- **Steps:** spec `supersede` tests (3)
- **Expected:** mismatch drops; both unverifiable variants proceed
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 3/3

### S5 — Deleted doc: no zombie resurrection (review fix)
- **Confirms:** review C1 — `exists:false` (delete+recreate gap or plain delete) → drop before all guards; `setTrackedDoc(merge)` never reaches a nonexistent doc
- **Steps:** spec `doc deleted` test — fake mirrors Firestore (`exists:false → data()→undefined`)
- **Expected:** all call arrays empty
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED

### S6 — Publish failure swallowed post-write (review fix)
- **Confirms:** review M1 — publish throw after READY write → swallowed+logged, no re-enqueue (previously: throw → re-enqueue → already-ready early return → notification silently lost); same at max attempts
- **Steps:** spec `publish throw` tests (2)
- **Expected:** no rethrow; `enqueues === []`; doc state still committed
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 2/2

### S7 — Retry chain: re-enqueue preserves docCreatedAtMs; enqueue failure propagates
- **Confirms:** AC5 — fetch fail at attempt <5 → `enqueue({symbol, attempt+1, docCreatedAtMs})` unchanged; enqueue throw → propagates for the `maxAttempts:5` dispatch retry (review C2 — the rethrow now actually retries)
- **Steps:** spec `retry` tests (2)
- **Expected:** payload ms preserved; `enqueue boom` propagates
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 2/2

### S8 — Already-ready idempotency
- **Confirms:** AC6 partial — doc `READY` → early return, zero work
- **Steps:** spec `already ready` test
- **Expected:** no fetch/write/publish/enqueue
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED

### S9 — Trigger-core refactor regression
- **Confirms:** `on-symbol-added.core.ts` consuming shared `symbol-added-payloads.ts` + `timestampToMillis` is behavior-identical (shipped code touched in review round)
- **Steps:** `on-symbol-added.test.ts` 27 tests + `symbol-added.publisher.test.ts` 5 tests
- **Expected:** all green, byte-for-byte publish shapes
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 32/32

## Manual UI/UX refinement pass
Not applicable — no user-facing surface (backend Cloud Task worker).

## Findings
None.

## Traceability
| AC | Scenario |
|---|---|
| 1 — shell wiring only | S1 |
| 2 — success → ready + source | S2 |
| 3 — max-attempts dual write/publish, `_isActive` untouched | S3 |
| 4 — docCreatedAtMs mismatch → drop | S4 |
| 5 — re-enqueue preserves ms | S7 |
| 6 — spec coverage | S2–S8 (all spec-driven) |
| Review C1 — exists:false | S5 |
| Review C2 — maxAttempts | S7 |
| Review M1 — safePublish | S6 |
| Review m2 — shared payloads | S9 |

## Regression / smoke
- [x] Full jest suite 1594/1594 — no regressions
- [x] `tsc --noEmit` clean for the change-set
- [x] Endpoint matrix (#297) unaffected — `onboarding_failed` docs still resolve delete+recreate → 202

## Verdict
**PASS** — all 9 scenarios green; no findings; no user-facing surface.

## Results log
| Run | Date | Command | Result |
|---|---|---|---|
| 1 | 2026-12-04 | `jest company-overview-onboarding.test.ts` | 16/16 PASS |
| 2 | 2026-12-04 | `jest on-symbol-added + publisher` | 32/32 PASS |
| 3 | 2026-12-04 | `jest` (full) | 1594/1594 PASS |
| 4 | 2026-12-04 | `tsc --noEmit` | 0 errors in change-set |
