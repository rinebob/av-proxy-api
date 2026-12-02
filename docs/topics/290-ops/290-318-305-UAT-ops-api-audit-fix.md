**Topic:** API Audit and Remediation  
**Topic Slug:** api-audit-fix  
**Thread:** Auth Surface Remediation  
**Thread Slug:** auth-surface-remediation  
**Issue:** #318  
**Thread Parent:** #291  
**Topic Parent:** #290  
**Task:** #305  
**Domain:** OPS  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-11-30  
**Last Updated:** 2026-11-30  

# UAT — BE: authenticateServiceAccount + requireOptionsEnabled helpers (#305)

## Scope

Task #305 delivers the two structural helpers the rest of the auth-surface remediation migrates onto:

- `authenticateServiceAccount(req, res, deps?)` in `functions/src/v2/utils/auth.ts` — OIDC-only partner auth: Google tokeninfo verification, explicit 403 for Firebase tokens (detected via `securetoken.google.com` iss, never tokeninfo-called), allowlist + `EXPECTED_GOOGLE_AUDIENCE` enforced inside, fail-closed 500 on empty audience config, strict `Bearer` parsing, partner error envelope `{ok:false, error, code, timestamp}`, zero CORS headers. OIDC plumbing moved `utils.ts` → `auth.ts`; `authenticateRequestEither` re-imports it and is behaviorally unchanged.
- `requireOptionsEnabled(symbol, res, deps?)` + canonical `sendPartnerError` in `functions/src/v2/partner/partner-handler-base.ts` — 404 `NOT_FOUND` untracked / 403 `OPTIONS_NOT_ENABLED` disabled; `defaultTrackedSymbolDocReader` exported from `options-enabled-gate.ts`.
- `UNAUTHENTICATED` added to `HistoricalOptionsErrorCode`; partner-handler-base re-exports the helper + the two auth secrets (single declaration site).

Task acceptance criteria:
1. Helper verifies OIDC via tokeninfo, rejects Firebase tokens, enforces allowlist + aud inside
2. Empty `EXPECTED_GOOGLE_AUDIENCE` config rejects (fail-closed) — never silent accept
3. `requireOptionsEnabled` emits `OPTIONS_NOT_ENABLED` in partner error shape
4. Jest specs green: OIDC pass / Firebase 403 / bad aud / empty aud / missing token

**Descoped (with reason):** live in-production acceptance of a real allowlisted SA call — nothing calls the helper yet; the first deployed consumer is Task #307's partner migration. Live-SA verification belongs to that task's UAT.

## Prerequisites

- Repo checkout on `prod`; `cd functions` for all commands; `npm ci` already done
- `npx jest` and `npx tsc` runnable
- For S4 (prod Firestore read): Application Default Credentials with Firestore read on `alpha-vantage-proxy-api` (`gcloud auth application-default login`), and `GCLOUD_PROJECT=alpha-vantage-proxy-api` if ADC has no quota project
- For S3 check D (optional real-token e2e): `gcloud auth print-identity-token` available; the check auto-skips otherwise

## Getting to the feature

There is no UI surface — the helpers are library code. Exercise them via the committed specs and verify scripts:

```bash
cd functions
npx jest tests/v2/utils/auth.test.ts tests/v2/partner/partner-handler-base.test.ts
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-305-sa-auth-helper.ts
GCLOUD_PROJECT=alpha-vantage-proxy-api npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-305-options-gate.ts
```

## Automated evidence (executed this session)

- `npx jest tests/v2/utils/auth.test.ts tests/v2/partner/partner-handler-base.test.ts` — 17 tests green (auth 13, gate 4)
- `npx jest` (full suite) — 118 suites / 1409 tests green
- `npx tsc --noEmit -p tsconfig.json` + `-p scripts/tsconfig.json` — clean
- `scripts/verify/api-audit-305-sa-auth-helper.ts` — all checks passed incl. real gcloud OIDC token → 403 aud_mismatch
- `scripts/verify/api-audit-305-options-gate.ts` — all checks passed vs prod `tracked_symbols` (AAPL enabled pass, fake symbol 404)

## Scenarios

### S1 — SA-helper unit spec suite
- **Confirms:** AC1, AC2, AC4 — OIDC pass, Firebase 403 (no tokeninfo call), bad aud 403, non-allowlisted 403, empty-aud 500 fail-closed, missing/malformed Bearer 401, dep-throws 500, no CORS, no response on success
- **Steps:** `cd functions && npx jest tests/v2/utils/auth.test.ts`
- **Expected:** 13 tests pass
- **Result:** ☒ PASS — 13/13 green, 2026-11-30

### S2 — Options-gate unit spec suite
- **Confirms:** AC3 — enabled pass (no response written), uppercase normalization, untracked → 404 NOT_FOUND, disabled → 403 OPTIONS_NOT_ENABLED in partner envelope
- **Steps:** `cd functions && npx jest tests/v2/partner/partner-handler-base.test.ts`
- **Expected:** 4 tests pass
- **Result:** ☒ PASS — 4/4 green, 2026-11-30

### S3 — SA helper against REAL tokeninfo + real config resolution
- **Confirms:** AC1, AC2 end-to-end without mocks — fail-closed on unconfigured audience (500 INTERNAL_ERROR, no ACAO), real `oauth2.googleapis.com/tokeninfo` rejection of garbage token (401 UNAUTHENTICATED), Firebase short-circuit (403, zero tokeninfo calls), optional real OIDC token → 403 aud_mismatch
- **Steps:** `cd functions && npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-305-sa-auth-helper.ts`
- **Expected:** `=== All verification checks passed ===` (check D skips gracefully without gcloud)
- **Result:** ☒ PASS — all 13 checks passed incl. real gcloud token aud_mismatch 403, 2026-11-30

### S4 — Options gate against REAL prod tracked_symbols
- **Confirms:** AC3 against the real gate read — discovers a live `optionsEnabled==true` symbol (AAPL), gate returns true with no error written; `VERIFY_NOT_A_SYMBOL` → 404 NOT_FOUND envelope
- **Steps:** `cd functions && GCLOUD_PROJECT=alpha-vantage-proxy-api npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-305-options-gate.ts`
- **Expected:** `=== All verification checks passed ===`
- **Result:** ☒ PASS — all 8 checks passed, 2026-11-30

### S5 — Regression: full suite + typecheck
- **Confirms:** the `utils.ts` rewire (moved plumbing) and re-exported secrets didn't break the 16 unmigrated partner handlers or anything else
- **Steps:** `cd functions && npx jest && npx tsc --noEmit -p tsconfig.json && npx tsc --noEmit -p scripts/tsconfig.json`
- **Expected:** all suites pass; both typechecks clean
- **Result:** ☒ PASS — 1409/1409 green, both tsc clean, 2026-11-30

### S6 — Negative/security spot-check: strict Bearer parsing
- **Confirms:** a server-to-server surface rejects non-Bearer credentials — `Basic abc123`, bare `token`, `Bearer` alone, double-spaced `Bearer  x` all → 401 before any tokeninfo call
- **Steps:** covered by the `malformed schemes` spec in S1 (4 cases asserted)
- **Expected:** all four → 401 UNAUTHENTICATED
- **Result:** ☒ PASS — inside S1, 2026-11-30

## Manual UI/UX refinement pass
- Not applicable — backend helper only, no user-facing surface
- **Result:** ☒ N/A

## Findings

None. The review round already folded its findings into the implementation (UNAUTHENTICATED code, strict Bearer, secret single-ownership, test gaps); QA found no new defects.

## Traceability

| Acceptance criterion | Scenario |
|---|---|
| AC1 — OIDC via tokeninfo, Firebase rejected, allowlist+aud inside | S1, S3 |
| AC2 — empty EXPECTED_GOOGLE_AUDIENCE rejects fail-closed | S1, S3 |
| AC3 — OPTIONS_NOT_ENABLED in partner error shape | S2, S4 |
| AC4 — jest specs green | S1, S2, S5 |

## Regression / smoke

- [x] `authenticateRequestEither` behaviorally unchanged (same logic, re-imported plumbing) — covered by S5 full suite incl. 11 partner specs
- [x] `secrets: [allowedServiceAccounts, expectedGoogleAudience]` arrays in partner `functionOptions` still resolve — same SecretParam objects via re-export (S5 compile + iv-metrics/partner specs)
- [x] `createOptionsEnabledChecker` unchanged — `defaultReader` renamed to `defaultTrackedSymbolDocReader`, same function (S5: options-enabled-gate.test.ts green)
- [x] No CORS regression on partner error paths — S1 no-ACAO assertions + S3 check A

## Verdict

**PASS** — all scenarios green with recorded evidence; one descoped item (live SA call) deferred to #307's UAT by design, not a blocker.

## Results log

- 2026-11-30 — Full UAT executed in-session: S1–S6 PASS; verify scripts re-run against real tokeninfo + prod Firestore green; full suite 1409 green; tsc clean ×2. QA issue #318.
