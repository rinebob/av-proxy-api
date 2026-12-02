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

# Test Plan — FE: Auth Surface Remediation

## Scope

Two changes: BZ feature/plumbing removal and the TI function-map repoint. Tests verify nothing references the deleted surface and the TI service hits the new endpoint. No new UI behavior is introduced, so no new E2E journeys.

## E2E User Journeys

- **J1 — Chart indicators:** signed-in user opens chart view → indicators load via `getTechnicalIndicatorsV2` (network call shows the new URL, 2xx).
- **J2 — No BZ surface:** bz-calendar-view route 404s / nav entry absent; no runtime reference errors in console.

## Integration Tests

- `technical-indicators.service` issues requests to `getTechnicalIndicatorsV2` — update existing spec expectations that assert `partnerTechnicalIndicatorsV2` URLs.
- App bootstrap: no provider/import resolution errors after BZ plumbing removal (`app.config.ts`, `api.tokens.ts` clean).

## Unit Tests

- Update `technical-indicators.service.spec.ts`: every assertion on `partnerTechnicalIndicatorsV2` → `getTechnicalIndicatorsV2`.
- Purge BZ references in `chart-view.component.spec.ts`, `chart-view.store.spec.ts`, `data-maintainer-view` specs, `symbol-manager.service.spec.ts`, `alpha-vantage.store.spec.ts` — remove fixtures/expectations tied to BZ endpoints or the deleted feature.
- `fe-common-app.ts`/`fe-common-fn.ts` map tests (if any enumerate entries): assert no `Benzinga*` entries and presence of `getTechnicalIndicatorsV2`.

## Test Seams

- HTTP interception seam stays the existing `HttpTestingController` pattern in the TI service spec — assert request URL, not transport internals.
- No Firestore/auth seams change.

## Test data / fixtures

- Remove BZ-shaped fixtures (calendar payloads, logo payloads) with the specs that use them.
- TI fixtures unchanged — response shape is identical between old and new endpoints.

## Existing Test Coverage

- `technical-indicators.service.spec.ts` already exercises the service's URL + response handling — the spec survives; only the expected URL changes.
- `bz-calendar-view` and `benzinga-logo.service` specs are deleted with their sources.

## Edge Cases

- TI repoint before BE-3a deploys = 404s in the app — the FE-2 task's blocker must be honored; spec-side there's nothing to test, it's a deploy-order fact.
- Shared spec files that fixture BZ data for unrelated tests (e.g., generic payload fixtures) — keep generic fixtures, drop only BZ-specific assertions.
- Templates referencing `company-logo-gallery` or the BZ feature — a compile pass (`ng build`) is the check; dead template refs fail the build.

## Verify relay

- `ng build` — zero errors/warnings beyond pre-existing.
- `npx jest` under `src/` — green with updated expectations.
