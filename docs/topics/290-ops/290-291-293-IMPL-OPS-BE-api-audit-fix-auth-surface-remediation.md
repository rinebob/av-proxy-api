**Topic:** API Audit and Remediation  
**Topic Slug:** api-audit-fix  
**Thread:** Auth Surface Remediation  
**Thread Slug:** auth-surface-remediation  
**Issue:** #293  
**Thread Parent:** #291  
**Topic Parent:** #290  
**Domain:** OPS  
**Type:** IMPL  
**Status:** Draft  
**Created:** 2026-11-29  
**Last Updated:** 2026-11-29  

# Implementation Plan — BE: Auth Surface Remediation

## Architecture overview

Three auth shells, three helpers, one shared gate. Partner endpoints get a dedicated OIDC-only helper (`authenticateServiceAccount`) so "partner = service-account" is enforced by the helper's contract, not by remembered boilerplate. Internal endpoints keep Firebase `authenticateRequest` + `withCors`. Ops triggers converge on the shared `requireAdminSecret` + `defineSecret`. Options gating unifies on `requireOptionsEnabled`. Dead surface (Benzinga pipeline, emulator constructs, dev endpoints) is deleted outright.

Every endpoint fix is expressed as *migration to the helper* — the helper is built first so no file is touched twice.

## Boundary

Covers all changes under `functions/src/`, `functions/package.json`, `package.json`, `firebase.json`, and auth-model docs under `docs/partner/`. Frontend file changes are owned by the FE plan (IMPL-OPS-FE). NOT-scope: ST/rel-str changes, IAM policy writes (verification + report only), Firebase sign-up policy, `partnerAddTrackedSymbolV2` (#274 — already spec'd SA-only), data payload semantics.

## Files

```
functions/src/v2/utils/auth.ts                          — MODIFIED: add authenticateServiceAccount (OIDC-only, fail-closed aud)
functions/src/v2/utils/utils.ts                         — MODIFIED: delete authenticateRequestEither when unreferenced
functions/src/v2/utils/cors-middleware.ts               — MODIFIED: stop emitting ACAO:* on error paths outside internal surface
functions/src/v2/common/http-admin.ts                   — MODIFIED: requireAdminSecret stays the single guard; defineSecret everywhere
functions/src/v2/partner/partner-handler-base.ts        — MODIFIED: helper re-export / shared-gate wiring
functions/src/v2/partner/*.ts (16 files)                — MODIFIED: migrate to authenticateServiceAccount; drop withCors; dataReadyPublish mounts secrets
functions/src/v2/common/functions/get-technical-indicators.ts — NEW: internal TI shell (Firebase + withCors)
functions/src/v2/symbol-flags/spread-validator.utils.ts — MODIFIED: ALLOWED_SYMBOLS → requireOptionsEnabled
functions/src/v2/alpha-vantage/alpha-vantage-gateway.ts — MODIFIED: Firebase auth + withCors (internal surface)
functions/src/v2/alpha-vantage/bulk-import/bulk-import-symbols.function.ts — MODIFIED: request.auth + admin claim
functions/src/v2/symbol-flags/functions/set-options-enabled.function.ts — MODIFIED: admin claim check
functions/src/v2/alpha-vantage/jobs/time-series-jobs.http.ts     — DELETED (dev endpoint)
functions/src/v2/alpha-vantage/jobs/intraday-snapshot-jobs.http.ts — DELETED (dev endpoints)
functions/src/v2/benzinga/**                            — DELETED (whole tree)
functions/src/index.ts                                  — MODIFIED: drop BZ exports, dev exports, env-loader block
functions/src/** (~10 files)                            — MODIFIED: remove FUNCTIONS_EMULATOR branches
package.json                                            — MODIFIED: drop emulators:* scripts
functions/package.json                                  — MODIFIED: drop dev:emu / serve
firebase.json                                           — MODIFIED: drop emulators config
docs/partner/partner-endpoint-inventory.md              — MODIFIED: fix auth/gate rows, drop ghost endpoint
docs/partner/partner-auth-and-audience.md               — MODIFIED: document SA-only model + fail-closed audience
functions/tests/**                                      — NEW/UPDATED: helper + gate + endpoint-shell specs
```

## Modules

### 1. `v2/utils/auth.ts` — `authenticateServiceAccount` (new)

Extracts the Bearer token, verifies it via the existing Google tokeninfo path (`validateGoogleOidcToken`), then enforces **both** checks internally: principal ∈ `ALLOWED_SERVICE_ACCOUNT_EMAILS` and `aud` ∈ `EXPECTED_GOOGLE_AUDIENCE` with **fail-closed** semantics — an empty audience config throws/rejects rather than silently skipping. Returns the verified `serviceAccountEmail` principal; on any failure sends the uniform partner 401/403 via `sendPartnerError` and returns null. No Firebase path exists inside this function — that is the point.

### 2. `v2/partner/partner-handler-base.ts` — shell wiring (modified)

Re-exports/standardizes the SA-only call so migrated handlers are one-line: `const sa = await authenticateServiceAccount(req, res); if (!sa) return;`. Keeps `sendPartnerError` as the single error-shape emitter (which also fixes the `ACAO:*` leak on partner error responses).

### 3. `requireOptionsEnabled` (new shared gate)

One function answering "is this symbol options-enabled" → `403 OPTIONS_NOT_ENABLED` in the established partner error shape. Replaces: per-handler `optionsEnabled` reads, static `ALLOWED_SYMBOLS` (spread endpoints), tracked-only gating (`partnerHistoricalOptionsV2`), and `iv-rank-latest` membership checks — each migrated to call the gate.

### 4. Partner endpoint migration (16 files)

All 16 `partner*` modules: `authenticateRequestEither` + optional `serviceAccountEmail` check → `authenticateServiceAccount`. Remove `withCors` wrappers (server-to-server doesn't need CORS). `partnerDataReadyPublishV2` additionally gains `functionOptions` declaring the two secrets so `.value()` resolves — today the OIDC path is dead code.

`partnerTechnicalIndicatorsV2` is the exception: it splits. The partner shell goes SA-only; a new `getTechnicalIndicatorsV2` internal endpoint (same domain service, Firebase + withCors) serves the Angular chart caller.

### 5. Internal + callable fixes

- `alphaVantageApiV2`: replace Origin-header check with `authenticateRequest` + `withCors`.
- `bulkImportSymbolsV2`: require `request.auth` + `admin` custom claim (pattern from `storageFileViewer`).
- `setOptionsEnabledV2`: same admin-claim gate.
- `cors-middleware.ts`: error responses must not emit `Access-Control-Allow-Origin: *` outside the internal surface.

### 6. Removals

- `functions/src/v2/benzinga/` — entire tree (gateway, factory, handlers, request-configs, data-refresher) plus its three index.ts exports. Post-deploy ops follow-ups (tracked in the task, executed outside the repo): delete `BENZINGA_API_KEY` secret, BZ Cloud Scheduler jobs.
- Dev endpoints: `time-series-jobs.http.ts`, `intraday-snapshot-jobs.http.ts` deleted; exports removed.
- Emulator constructs: `FUNCTIONS_EMULATOR` branches (~10 files), the `index.ts` dotenv loader block, `local-dev.env` loading, `emulators:*`/`dev:emu`/`serve` npm scripts, `firebase.json` emulators section, `.firebase/emulator-data`.

## Contracts

- `authenticateServiceAccount(req, res): Promise<{ serviceAccountEmail: string } | null>` — null means the response was already sent.
- Partner error shape unchanged: `{ok:false, error, code, timestamp}` via `sendPartnerError` — codes `UNAUTHENTICATED` / `FORBIDDEN` / `OPTIONS_NOT_ENABLED`.
- No request/response payload changes anywhere — auth shells only.
- `getTechnicalIndicatorsV2` request/response shape mirrors `partnerTechnicalIndicatorsV2` exactly (same domain service).

## Decisions

- Helper-first over inline-patches — every endpoint touched exactly once; kills the opt-in that caused the drift.
- New OIDC-only helper over a flag on `authenticateRequestEither` — "either" is the footgun; an SA-only function makes the partner contract structural.
- Fail-closed audience inside the helper over per-handler guards — the four fail-closed endpoints become the norm, not the exception.
- SA-only for the 5 dual-auth reads over keeping dual-auth — verified no browser caller; dual-auth is pure attack surface.
- TI split over dual-auth — real browser caller exists; it's an internal endpoint wearing a partner shell.
- `bulkImportSymbolsV2` admin-gated over deleted — used by operator scripts.
- Emulator removal over guarding dev endpoints — user confirmed emulators unused; deleting removes the hole AND the maintenance burden.
- `authenticateRequestEither` deleted if migration leaves it unreferenced — no footgun helpers.

## Sequence / phases

1. **BE-1 Helpers** — `authenticateServiceAccount`, `requireOptionsEnabled`, ops convergence. Tests green.
2. **BE-2 Partner migration** — 15 endpoints → helper; dataReadyPublish secrets mount; de-CORS. (TI partner shell tightens in BE-3b.)
3. **BE-3a TI split** — deploy `getTechnicalIndicatorsV2` (internal). → hands off to FE
4. **BE-4 Internal/ops fixes** — AV gateway, both admin-claim callables, spread gate migration.
5. **BE-3b TI partner shell → SA-only** — after FE swap deploys.
6. **BE-5 Removals** — BZ tree, dev endpoints, emulator constructs.
7. **BE-6 Docs + verification** — inventory/auth docs, IAM invoker check, full tsc/jest.

## Prior art / regression

- `iv-metrics-query.ts` shared-seam pattern (`getIvMetricsV2`/`partnerIvMetricsV2`) — the TI split clones this shape.
- `storageFileViewer` `request.auth.token.admin` check — the admin-claim pattern for both callables.
- The 10 existing SA-check handlers show exactly what the helper absorbs.
- Regression watch: `sendPartnerError` CORS headers on error paths; `functionOptions` secret mounts on `partnerDataReadyPublishV2`; Cloud Tasks `*Task` wrappers are untouched (job pipeline unaffected by dev-endpoint deletion).

## Verify relay

- `cd functions && npx tsc --noEmit` after each phase; `npx jest` green.
- Prod smoke per `.devin/workflows/deploy-partner-endpoint.md` for migrated endpoints (impersonated-SA OIDC POST/GET).
- Post-removal: grep export surface for dangling references; `firebase deploy --only functions` on a canary subset before full push.

## Risks / open seams

- `functions/lib/` stale compiled output may mask a deleted-file import until a clean build — build must run before deploy.
- Other sessions hold dirty files (`index.ts` ops-alerts export, #274 IMPL landing) — `index.ts` edits must merge, not overwrite.
- Admin-claim provisioning for `bulkImportSymbolsV2`/`setOptionsEnabledV2` operators — verify claim exists before deploy or the callables break for everyone.
- Emulator removal reaches `package.json`/`firebase.json` — shared files; coordinate if another session edits them.
- 5 dual-auth reads tightening is technically a contract narrowing for any unknown Firebase caller — audit found none; IAM/logs check during verification would catch a stray caller.
