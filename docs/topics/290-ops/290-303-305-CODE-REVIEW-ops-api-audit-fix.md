**Topic:** API Audit and Remediation  
**Topic Slug:** api-audit-fix  
**Thread:** Auth Surface Remediation  
**Thread Slug:** auth-surface-remediation  
**Issue:** #303  
**Thread Parent:** #291  
**Topic Parent:** #290  
**Task:** #305  
**Domain:** OPS  
**Type:** CODE-REVIEW  
**Status:** Approved  
**Created:** 2026-11-30  
**Last Updated:** 2026-11-30  

# Code Review — Task #305: authenticateServiceAccount + requireOptionsEnabled helpers

## Summary

Three axes ran in parallel (Standards, Spec, Thermo-nuclear) plus the full Jest suite and two real-path verify scripts. The change adds the SA-only partner auth gate (`authenticateServiceAccount`), the shared options-enabled gate (`requireOptionsEnabled`), and a canonical partner error emitter — the structural helpers every later remediation task migrates onto. OIDC plumbing moved `utils.ts` → `auth.ts` (utils already imports auth, so a reverse import would cycle); `authenticateRequestEither` re-imports and is unchanged — it stays until #307 migrates its callers.

**No CRITICAL or MAJOR findings on any axis.** One spec deviation (401 code `UNAUTHORIZED` vs the contract's `UNAUTHENTICATED`) was found and fixed during review.

## Pass protocol

```text
First pass complete — Spec found 1 spec-code deviation (UNAUTHENTICATED vs UNAUTHORIZED) + missing helper re-export; Standards found 4 MINORs (envelope 3rd copy, duplicate defineSecret, enum-bypassing code strings, untested catch); Thermo-nuclear found 5 MINORs (loose Bearer parsing, envelope copy, CSV-reader duplication, duplicate secrets, test gaps) + NITs
Second pass complete — every finding dispositioned: 8 fixed in this pass (error code + enum member, re-export, strict Bearer regex, readCsvConfig dedupe, single-owner secrets, express typing, 3 new test cases, verify-script casts); emitter-consolidation judo deferred to #307 with reason; re-verified: 1409 tests green, tsc clean ×2 configs, both verify scripts re-run green
Convergence: PASS — all CRITICAL/MAJOR = 0, all MINORs fixed or explicitly deferred; nothing unexamined
```

## Findings by severity

### Critical
None.

### Major
None. (The `UNAUTHENTICATED` spec deviation was reported MAJOR by Spec and fixed in-review — see below.)

### Minor — fixed in this review

| Finding | Axis | Fix |
|---|---|---|
| 401 code was `UNAUTHORIZED`; IMPL Contracts specify `UNAUTHENTICATED` | Spec | `UNAUTHENTICATED` added to `HistoricalOptionsErrorCode`; auth.ts emits it; tests + verify updated |
| Spec §2 wanted the SA call re-exported from partner-handler-base | Spec | `authenticateServiceAccount` + types re-exported |
| Raw-token leniency inherited from `either` (`Basic x`, bare tokens accepted) | Thermo | Strict `/^Bearer (\S+)$/` — no leniency on a server-to-server surface |
| `getAllowedServiceAccounts`/`getExpectedGoogleAudiences` duplicated a ~50-line CSV-config skeleton | Thermo | Extracted `readCsvConfig(secret, envVars, lowercase)` |
| Two `defineSecret` declarations for the same keys (auth.ts + partner-handler-base) | Both | auth.ts is the single owner; partner-handler-base re-exports |
| `code: string` bypassed the error-code enum | Standards | Enum now contains `UNAUTHENTICATED`; literals match enum values |
| Catch branch (dep throws → 500) untested | Standards | Test added |
| Missing: malformed-scheme cases, empty `decoded.email`, no-response-on-success | Thermo | 3 tests added (13 auth tests total) |
| `req: any, res: any` | Thermo | Typed `Request`/`Response`; mocks cast `as unknown as` |

### Minor — deferred

| Finding | Why deferred |
|---|---|
| `sendPartnerAuthError` is a 3rd copy of the partner envelope | auth.ts cannot import `partner-handler-base` (GCS adapter deps) nor the enum file (pulls the `alpha-vantage/utils` barrel → `utils/utils.ts` → auth.ts cycle). Canonical emitter lives in `partner-handler-base.ts` for #307 to migrate handlers onto; the private copy is the layering-correct choice until then. |
| `Promise<any \| null>` on `validateToken` — could be a `GoogleTokenInfo` type | Consistent with legacy `either` typing; #307's migration can introduce the type when it rewires callers. |

### Nits — accepted as-is
- auth.ts could split Firebase-auth vs OIDC into two modules (321 lines, under the 500 cap — premature)
- `requireOptionsEnabled` near-duplicates the checker's flag read — justified: `createOptionsEnabledChecker` can't distinguish 404 vs 403
- catch-block could theoretically double-send if the emitter itself throws mid-response — theoretical only

## Test results

- `tests/v2/utils/auth.test.ts` — 13 cases: valid OIDC, lowercase normalization, missing/empty/malformed Bearer (4 schemes), tokeninfo-invalid 401, Firebase 403 w/o tokeninfo, empty-aud 500 fail-closed, aud-mismatch 403, non-allowlisted 403, no-email 403, dep-throws 500, no CORS headers, no response on success
- `tests/v2/partner/partner-handler-base.test.ts` — 4 cases: enabled pass, symbol uppercasing, 404 untracked, 403 OPTIONS_NOT_ENABLED
- Full suite: **1409/1409 green** (118 suites)
- `tsc --noEmit` clean on `tsconfig.json` + `scripts/tsconfig.json`
- Verify scripts (real prod paths, read-only): `api-audit-305-sa-auth-helper.ts` — real tokeninfo rejection, fail-closed config, Firebase short-circuit, real gcloud OIDC token e2e (403 aud_mismatch). `api-audit-305-options-gate.ts` — prod `tracked_symbols` read (AAPL pass, fake symbol 404). **Both pass.**

## Verdict

**PASS** — proceed to `/proj qa`.
