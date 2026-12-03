**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** #323  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Task:** #297  
**Domain:** PARTNER  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-12-02  
**Last Updated:** 2026-12-02  

# UAT — partnerAddTrackedSymbolV2 endpoint (core + shell + export) (#297)

## Scope
New `POST partnerAddTrackedSymbolV2` HTTPS endpoint. Shell: `onRequest`, **SA-only** `authenticateServiceAccount` (allowlisted Google OIDC SA; no Firebase path), no `withCors` (server-to-server — no browser preflight), secrets `[allowedServiceAccounts, expectedGoogleAudience]`, **no AV secret**; non-POST (incl. OPTIONS) → 405. Core `addTrackedSymbolCore` resolves the doc-state matrix in a single transaction: `pending`/`onboarding_failed` → delete+create → `202 ACCEPTED`; `_isActive===true` → `200 ALREADY_TRACKED` (incl. `price_data_ready`); `_isActive`≠true → merge → `200 REACTIVATED`; no doc → `create()` → `202 ACCEPTED` (create-conflict race → `202`).

**Spec deviation (user-directed):** original AC specified OPTIONS→204 + `withCors` + `authenticateRequestEither`. Post-implementation the shell was revised to the #305 auth-remediation model: SA-only auth, no CORS middleware, OPTIONS falls through to 405. Rationale: partner S2S callers never send preflights; CORS surface is browser-only. Recorded here as accepted.

Task acceptance criteria (post-revision):
1. Endpoint exported as `partnerAddTrackedSymbolV2`; no `ALPHAVANTAGE_API_KEY` in function options
2. Matrix ordering: `onboarding_failed` + `_isActive:false` → recreate (not REACTIVATED)
3. `price_data_ready` + active → ALREADY_TRACKED
4. Minimal doc: no `type`/`name`; flag defaults; `_source` only when supplied
5. 405 non-POST incl. OPTIONS; 400 INVALID_SYMBOL/INVALID_SOURCE; 5xx INTERNAL_ERROR
6. Matrix in one transaction; spec covers every row + format rejects + race + tolerance

## Prerequisites
- Repo `av-proxy-api` on `prod`; `cd functions && npm run copy-shared` already run
- Local-only checks (jest, tsc, read-only verify script with stubbed tx)
- Deployed-endpoint smoke is Phase-5 (task #300, `partner-277-add-endpoint.ts`)

## Getting to the feature
No route — backend endpoint. Exercise via command line:
- Verify: `cd functions && npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/partner-297-add-tracked-endpoint.ts`
- Spec: `cd functions && npx jest tests/v2/partner/add-tracked-symbol.test.ts --coverage=false`
- Regression: `cd functions && npx jest --coverage=false && npx tsc --noEmit`

## Automated evidence (executed this session)
- Verify script `partner-297-add-tracked-endpoint.ts`: **18/18 PASS** (2026-12-02)
- Spec `add-tracked-symbol.test.ts`: **39/39**
- Full jest suite: **1491/1492** — 1 failure is foreign #305-session WIP (`contract-availability-partner` 403 spec), unrelated to this diff
- `npx tsc --noEmit`: clean

## Scenarios

### S1 — Export + function options + auth surface
- **Confirms:** AC1 — exported as `partnerAddTrackedSymbolV2` from `index.ts`; secrets `[allowedServiceAccounts, expectedGoogleAudience]` only; no AV secret; SA-only `authenticateServiceAccount`; no `withCors`
- **Steps:** verify script wiring checks + source inspection
- **Expected:** all wiring assertions PASS
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — verify 18 PASS incl. all shell-wiring checks

### S2 — Request validation
- **Confirms:** AC5 (4xx) — missing/empty/non-string/illegal/whitespace/21-char/`..`/`.`/`---` symbol → `400 INVALID_SYMBOL`; non-string or >128 `source` → `400 INVALID_SOURCE`; unknown body fields ignored
- **Steps:** spec `request validation` describe + verify checks
- **Expected:** every reject/accept row
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — spec 39/39 + verify

### S3 — Doc-state matrix in one transaction
- **Confirms:** AC2/3/4/6 — recreate on `pending`/`onboarding_failed` (delete-before-create pinned); `READY`/`price_data_ready`/no-status active → ALREADY_TRACKED (no writes); inactive/`_isActive`-absent → REACTIVATED merge (+`_source` when supplied); no doc → minimal create (no AV fields, flag defaults, `_source` only when supplied); create-conflict codes 6/9 → ACCEPTED
- **Steps:** spec `doc-state matrix` describe (tx-faithful fake with `ops[]` order log) + verify checks
- **Expected:** every row + ordering pin + both race codes
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — spec 39/39 + verify

### S4 — Regression
- **Confirms:** no neighboring breakage — index.ts export compiles, other partner endpoints untouched
- **Steps:** `npx jest --coverage=false` + `npx tsc --noEmit`
- **Expected:** suite green (modulo foreign WIP), tsc clean
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — 1491/1492 (foreign failure), tsc clean

## Manual UI/UX refinement pass
- Not applicable — no user-facing surface
- **Result:** ☒ N/A

## Findings
From code review (resolved/recorded — see CODE-REVIEW doc):
- MAJOR trigger-contract sequencing — **deploy constraint**: `partnerAddTrackedSymbolV2` must not reach prod before task #298's trigger lands; Phase-5 #300 owns the combined deploy. **Recorded; enforced by rollout plan.**
- MAJOR non-atomic get→set — **FIXED** (whole matrix in `runTransaction`)
- Regex/trim/`_source`-reactivate/dead-typing/405-timestamp/test-fake findings — **all FIXED**
- Residual nits (waived): local `CreatableDocRef`/`AddTrackedSymbolTx` interfaces; 500 echoes `e.message` (sibling convention); spec deviation on OPTIONS/auth recorded above

## Traceability
| Acceptance criterion | Scenario |
|---|---|
| AC1 export + options + auth | S1 |
| AC5 (4xx/405/5xx envelope) | S1, S2 |
| AC2/3/4/6 matrix + minimal doc + tx | S3 |
| Regression | S4 |

## Regression / smoke
- [ ] Other partner endpoints unaffected (shell is additive; only `index.ts` line shared)
- [ ] `partnerAddTrackedSymbolV2` compiles into the deploy bundle

## Verdict
☒ PASS ☐ FAIL ☐ BLOCKED — all scenarios green on prod + jest:
S1 wiring (SA-only, no CORS, no AV secret), S2 validation (incl. `..`/`---` rejects),
S3 full matrix in tx incl. ordering pin + both conflict codes, S4 suite 1491/1492 + tsc.
Deploy constraint recorded: endpoint must ship with/after the #298 trigger.
User-directed shell revision (SA-only, OPTIONS→405) supersedes the original AC wording.

## Results log
- 2026-12-02 — PASS — verify 18/18, spec 39/39, suite 1491/1492 (1 foreign), tsc clean; deploy-ordering constraint carried to ship notes
