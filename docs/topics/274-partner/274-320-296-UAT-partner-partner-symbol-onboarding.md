**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** #320  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Task:** #296  
**Domain:** PARTNER  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-11-30  
**Last Updated:** 2026-11-30  

# UAT — Symbol-onboarding service + bulkImport strict-match swap (#296)

## Scope
New `v2/alpha-vantage/services/symbol-onboarding.service.ts`: `SUPPORTED_SYMBOL_TYPES=['Equity','ETF']`; `strictMatchCandidates` extracted verbatim from bulkImportSymbolsV2's inline filter; `preferUSRegion`; `resolveSymbolOnboarding` (search → strict → US tiebreak → allowlist) returning the `OnboardingResolution` union. bulkImport swaps to the shared filter — no US tiebreak (queue-for-review semantics identical).

Task acceptance criteria:
1. `SUPPORTED_SYMBOL_TYPES` exported as `['Equity','ETF']`
2. `strictMatchCandidates` matches bulkImport's exact rule incl. `'1.0000'` string coercion
3. `resolveSymbolOnboarding` returns the full discriminated union; `UNSUPPORTED_TYPE` carries observed type in `detail`
4. `preferUSRegion` returns input unmodified when filter would empty the set
5. `bulkImportSymbolsV2` calls `strictMatchCandidates`; regression-identical (exactly-1 → auto-accept, multi → queue, zero → fail)
6. Service spec covers strict match, string scores, zero/multi/US-tiebreak, allowlist reject

## Prerequisites
- Repo `av-proxy-api` on branch `prod`; `cd functions && npm run copy-shared` already run
- No credentials/services/seed data — all checks are local (jest, tsc, read-only verify script with stubbed `search`)
- Pure refactor/service task: no UI surface, no deployed-function surface change (bulkImport semantics identical)

## Getting to the feature
No route — backend seam + refactor. Exercise via command line:
- Verify script: `cd functions && npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/partner-296-symbol-onboarding.ts`
- Service spec: `cd functions && npx jest tests/v2/alpha-vantage/symbol-onboarding.service.test.ts --coverage=false`
- Regression: `cd functions && npx jest --coverage=false && npx tsc --noEmit`

## Automated evidence (executed this session)
- Verify script `partner-296-symbol-onboarding.ts`: **17/17 PASS** (2026-11-30)
- Service spec `symbol-onboarding.service.test.ts`: **17/17 tests**
- Full jest suite: **1430/1430** across 119 suites (~49s)
- `npx tsc --noEmit`: clean

## Scenarios

### S1 — Allowlist + strict-match rule fidelity
- **Confirms:** AC1 + AC2 — `SUPPORTED_SYMBOL_TYPES=['Equity','ETF']`; strict match = case-insensitive symbol (both sides) + `matchScore===1.0` incl. `'1.0000'` coercion; missing symbol/score rejects; numeric score coerces; empty list → empty
- **Steps:** run the verify script + spec `strictMatchCandidates`/`SUPPORTED_SYMBOL_TYPES` describes
- **Expected:** all listed accept/reject outcomes
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — verify 17 PASS + spec 17/17

### S2 — Resolution union matrix
- **Confirms:** AC3 + AC4 — SYMBOL_NOT_FOUND on zero strict; `{ok, avFields}` 9-field mapping on single (Equity + ETF); UNSUPPORTED_TYPE + observed-type `detail`; AMBIGUOUS_MATCH + surviving-count `detail` (incl. all-non-US passthrough composition); US tiebreak prefers United States
- **Steps:** verify script stages + spec `resolveSymbolOnboarding`/`preferUSRegion` describes
- **Expected:** every outcome branch asserted
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — verify 17 PASS + spec 17/17

### S3 — bulkImport wiring + semantic parity
- **Confirms:** AC5 — bulkImport calls `strictMatchCandidates`; no `preferUSRegion` (queue-for-review unchanged); inline `matchScore === 1.0` filter gone
- **Steps:** verify script wiring checks (import/call present, inline filter + tiebreak absent) + `git diff` inspection of the swap hunk
- **Expected:** 1-line call replacing the 6-line filter; QUEUED_PENDING_NO_STRICT_MATCH / AUTO_ACCEPTED / FAILED branches untouched
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — verify 17 PASS + spec 17/17

### S4 — Spec coverage
- **Confirms:** AC6 — spec covers strict match, string/numeric scores, zero/multi/US-tiebreak, allowlist reject, all-non-US ambiguous composition
- **Steps:** `npx jest tests/v2/alpha-vantage/symbol-onboarding.service.test.ts --coverage=false`
- **Expected:** 17 tests, 0 failures
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — verify 17 PASS + spec 17/17

### S5 — Suite + typecheck regression
- **Confirms:** no neighboring breakage — bulkImport's callers/compile untouched, no other strict-match site exists
- **Steps:** `npx jest --coverage=false` + `npx tsc --noEmit` in `functions/`
- **Expected:** full suite green, tsc clean
- **Result:** ☒ PASS ☐ FAIL ☐ BLOCKED — verify 17 PASS + spec 17/17

## Manual UI/UX refinement pass
- Not applicable — no user-facing surface (backend seam + refactor)
- **Result:** ☒ N/A

## Findings
From code review (all non-blocking, recorded — see CODE-REVIEW doc):
- Nit: `avFields`/`avDoc` near-duplication — **waived** (unify if a third consumer appears)
- Nit (upstream follow-up): `AvSymbolSearchHandler.fetch` declares `ApiResponse<…>` but returns `response.data` raw — **flagged for a future task**
- Nit: source-string wiring checks in verify script — **waived** (convention-sanctioned)
- Sequencing note: `preferUSRegion`/`resolveSymbolOnboarding` have no production caller yet — task #298 (onSymbolAdded core) is the intended consumer

## Traceability
| Acceptance criterion | Scenario |
|---|---|
| AC1 allowlist constant | S1 |
| AC2 strict-match fidelity | S1 |
| AC3 resolution union + detail | S2 |
| AC4 preferUSRegion passthrough | S2 |
| AC5 bulkImport parity | S3 |
| AC6 spec coverage | S4 |
| No regression | S5 |

## Regression / smoke
- [ ] bulkImport AUTO_ACCEPTED/QUEUED/FAILED branch behavior unchanged (exactly-1/multi/zero)
- [ ] No other strict-match call site exists (only bulkImport used the inline filter)

## Verdict
☒ PASS ☐ FAIL ☐ BLOCKED — all 5 scenarios executed and green on prod + jest:
S1 strict-match fidelity (verify 17 PASS incl. '1.0000' coercion + missing-field rejects),
S2 full resolution union (incl. UNSUPPORTED_TYPE/AMBIGUOUS_MATCH detail + US tiebreak),
S3 bulkImport wiring verified (call present, inline filter + tiebreak absent),
S4 spec 17/17, S5 suite 1430/1430 + tsc clean. Manual refinement N/A (no UI surface).
Review nits waived/recorded in Findings; upstream `AvSymbolSearchHandler.fetch` type-lie flagged for a future task.

## Results log
- 2026-11-30 — PASS — verify 17/17, spec 17/17, suite 1430/1430, tsc clean; no findings blocking
