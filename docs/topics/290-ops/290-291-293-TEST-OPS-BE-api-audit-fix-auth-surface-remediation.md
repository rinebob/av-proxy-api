**Topic:** API Audit and Remediation  
**Topic Slug:** api-audit-fix  
**Thread:** Auth Surface Remediation  
**Thread Slug:** auth-surface-remediation  
**Issue:** #293  
**Thread Parent:** #291  
**Topic Parent:** #290  
**Domain:** OPS  
**Type:** TEST  
**Status:** Draft  
**Created:** 2026-11-29  
**Last Updated:** 2026-11-29  

# Test Plan — BE: Auth Surface Remediation

## Scope

Auth shells and gating across the three API surfaces plus removal of dead surface. Tests verify external behavior — status codes, error shapes, gate outcomes — not implementation details. No payload/semantics changes are tested because none exist.

## E2E User Journeys

- **J1 — ST OIDC read:** allowlisted SA token → `partnerTimeSeriesV2` (and one endpoint per migrated file) → 2xx. Verifies no regression for the real caller.
- **J2 — Firebase rejection:** valid Firebase ID token → any `partner*` endpoint → 403 service-account-required.
- **J3 — Anonymous rejection:** no token → `alphaVantageApiV2`, `bulkImportSymbolsV2`, any partner endpoint → 401/403.
- **J4 — Deleted surface:** `benzingaApiV2`, `processTimeSeriesJobDev`, `runIntradaySnapshotDev`, `processIntradaySnapshotJobDev` → 404 (function absent after deploy).
- **J5 — Ops trigger:** valid `x-admin-secret` → one ops trigger per migrated file → accepted; wrong/absent secret → 401.
- **J6 — TI split:** Firebase token → `getTechnicalIndicatorsV2` → 2xx; same token → `partnerTechnicalIndicatorsV2` → 403; OIDC → `partnerTechnicalIndicatorsV2` → 2xx.

## Integration Tests

- `authenticateServiceAccount` + a real migrated handler end-to-end (mock tokeninfo at the HTTP boundary): OIDC pass, Firebase 403, bad-aud reject, empty-`EXPECTED_GOOGLE_AUDIENCE` fail-closed.
- `partnerDataReadyPublishV2` with secrets mounted → OIDC path succeeds (regression: today it can never succeed).
- `requireOptionsEnabled` on one migrated endpoint per former mechanism: ALLOWED_SYMBOLS (spread), tracked-only (historical-options), iv-rank membership → uniform `OPTIONS_NOT_ENABLED` shape.
- `bulkImportSymbolsV2` + `setOptionsEnabledV2`: no-auth 401, non-admin Firebase 403, admin-claim Firebase 2xx.
- Export-surface check: `functions/src/index.ts` compiles with no BZ/dev exports; `npx tsc --noEmit` covers dangling imports.

## Unit Tests

- `authenticateServiceAccount`: valid OIDC → principal returned; Firebase token → 403; non-allowlisted SA → 403; aud ∉ config → 403; **empty audience config → reject (fail-closed)**; missing/malformed Bearer → 401; tokeninfo error → 401.
- `requireOptionsEnabled`: enabled → pass-through; disabled → `OPTIONS_NOT_ENABLED`; missing symbol → same gate behavior as siblings.
- `requireAdminSecret` adoption sites: correct secret → pass; wrong/missing → 401; `defineSecret` resolution (not `process.env`).
- `cors-middleware`: internal-surface error paths emit correct `ACAO`; partner-surface error responses emit **no** `ACAO:*`.
- Spread validator: disabled symbol → `OPTIONS_NOT_ENABLED` (was silent `ALLOWED_SYMBOLS` reject); enabled symbol → proceeds.

## Test Seams

- **tokeninfo seam** — mock the Google tokeninfo HTTP call (existing `validateGoogleOidcToken` tests already seam here; imitate).
- **Secret seams** — `defineSecret().value()` is stubbed per test (existing convention in partner specs).
- **Admin-claim seam** — `request.auth.token.admin` fabricated in callable-request fixtures.
- Handler-level mocks stay at the request/response boundary — never mock the helper's internals.

## Test data / fixtures

- Fake OIDC payload `{serviceAccountEmail, aud}` variants: allowlisted SA, stranger SA, wrong aud.
- Fake Firebase decoded token `{uid, admin?: true}`.
- Existing fixtures in partner endpoint specs — reuse, don't fork.

## Existing Test Coverage

- `utils`/`auth` specs already cover `validateGoogleOidcToken`, `authenticateRequest`, `authenticateRequestEither` — the new helper spec sits beside them; `either` specs are deleted with the function if it becomes unreferenced.
- Migrated partner endpoint specs keep their positive-path cases; dual-auth cases are deleted or converted to "gate returns null → handler performs no work" cases (a Firebase principal is unrepresentable from the SA-typed dep, so the per-endpoint Firebase→403 contract is covered by the `authenticateServiceAccount` helper spec and the post-deploy verify script, not per-endpoint specs).
- Verify scripts under `functions/scripts/verify/` (read-only prod smokes) — add one covering SA-only partner reads + Firebase rejection, following `options-data-180-internal-iv-metrics` conventions.

## Edge Cases

- Empty `EXPECTED_GOOGLE_AUDIENCE` must reject everywhere (the four fail-closed endpoints were the exception, now the rule).
- `partnerDataReadyPublishV2` preflight/OPTIONS behavior after de-CORS — server-to-server callers don't send OPTIONS; confirm no regression for ST's POST.
- Spread endpoint behavior change: symbols outside old `ALLOWED_SYMBOLS` (QQQ/TQQQ) but with `optionsEnabled=true` now succeed — intended widening, verify it answers the gate not the list.
- Callable `request.auth` absent (unauthenticated invocation) → 401, not a crash.
- Admin claim absent on token (plain Firebase user) → 403.

## Verify relay

- `cd functions && npx jest` — all specs green.
- `cd functions && npx tsc --noEmit` — zero errors after removals.
- Prod smoke post-deploy: impersonated-SA OIDC call per `.devin/workflows/deploy-partner-endpoint.md`; Firebase-token call to one migrated partner endpoint expecting 403; unauthenticated call to `alphaVantageApiV2` expecting 401.
