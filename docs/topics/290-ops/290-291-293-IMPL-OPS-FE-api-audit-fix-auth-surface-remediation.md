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

# Implementation Plan — FE: Auth Surface Remediation

## Architecture overview

Two surgical changes to the Angular app: (1) delete the entire Benzinga-facing feature and plumbing — the backend pipeline it calls is being retired; (2) repoint the technical-indicators function-map entry from `partnerTechnicalIndicatorsV2` to the new internal `getTechnicalIndicatorsV2` once that endpoint is live.

## Boundary

Covers `src/app/**` only. NOT-scope: any backend file (BE plan owns those), the BZ *data* in Firestore (backend concern), new UI features, styling changes. The app keeps calling `alphaVantageApiV2` — that endpoint gains Firebase auth on the BE side; the app's existing `auth.interceptor` already attaches the ID token, so no FE change is needed there.

## Files

```
src/app/feat/bz-calendar-view/**              — DELETED: whole feature (18 files: view, form, tables, selector, no-results, service, store)
src/app/common/fe-common-bz.ts                — DELETED
src/app/services/benzinga-logo.service.ts     — DELETED (logo source was Benzinga GET_COMPANY_LOGO)
src/app/common/fe-common-app.ts               — MODIFIED: drop BenzingaFunctionName import, 3 legacy URL map entries, BenzingaFunctions export, GET_BENZINGA_* map entries
src/app/common/fe-common-fn.ts                — MODIFIED: drop BenzingaFunctionName enum, BENZINGA gateway entry; add GET_TECHNICAL_INDICATORS_V2 enum entry
src/app/app.config.ts                         — MODIFIED: drop `benzinga: fnBase` provider entry + comment
src/app/core/api/api.tokens.ts                — MODIFIED: drop BZ token(s)
src/app/core/auth/auth.interceptor.ts         — MODIFIED: drop BZ-specific handling if present
src/app/core/services/firestore.service.ts    — MODIFIED: drop BZ collection helpers if present
src/app/feat/chart-view/** + other specs      — MODIFIED: purge BZ references from test expectations
routes/nav registration                       — MODIFIED: remove bz-calendar-view route + nav entries wherever registered
```

## Modules

### 1. `getTechnicalIndicatorsV2` repoint (small, deploy-ordered)

`fe-common-fn.ts` gains `GET_TECHNICAL_INDICATORS_V2 = 'getTechnicalIndicatorsV2'`; `fe-common-app.ts` function map points `PARTNER_TECHNICAL_INDICATORS_V2` entry (or a new entry — decide by what `technical-indicators.service` looks up) at the new URL. `technical-indicators.service` calls by map entry, so the change is map-level, not service-level. Specs asserting the old URL are updated.

**Blocked by BE-3a:** the map swap must not deploy before `getTechnicalIndicatorsV2` is live — the app would call a 404.

### 2. Benzinga removal (wide refactor, expand–contract not needed — it's all dead weight)

Delete in one pass: the `bz-calendar-view` feature, `fe-common-bz.ts`, `benzinga-logo.service.ts`, and every `BenzingaFunctionName`/`BenzingaFunctions`/`GET_BENZINGA_*`/`benzinga` reference in shared plumbing and config. `company-logo-gallery` either loses its logo source or is deleted with it — it renders BZ logos, so it goes too.

## Contracts

- No new FE contracts. The app's contract with `getTechnicalIndicatorsV2` is identical to today's `partnerTechnicalIndicatorsV2` (same request/response shape — BE mirrors it).
- Deleting BZ removes three legacy `.run.app` URLs from the function map — dead config cleanup, no caller impact once the feature is gone.

## Decisions

- Full feature deletion over stubbing — the data source itself is retired; a stub would be a permanently broken view.
- `benzinga-logo.service.ts` + `company-logo-gallery` deleted with the pipeline — their only upstream was BZ. If logos are wanted later, a different provider is a new feature, not a patch here.
- Function-map-level TI repoint over service edits — the map is the seam; the service doesn't change.
- No emulator-related FE cleanup needed — FE had no emulator constructs (verified: all emulator code is BE/tooling).

## Sequence / phases

1. **FE-1 BZ removal** — delete feature + plumbing + spec references; `ng build` green.
2. **FE-2 TI repoint** — enum + map + spec updates. **Blocked by BE-3a** (`getTechnicalIndicatorsV2` deployed). Ship after the app's next deploy.

## Prior art / regression

- Feature-removal prior art: deleted features leave route registrations, nav items, spec references, and enum entries — the file list above is the full sweep.
- Regression watch: `company-logo-gallery` consumers (any template referencing it must go too); `firestore.service.ts`/`auth.interceptor.ts` shared-plumbing edits — keep them minimal to avoid breaking unrelated callers mid-removal.

## Verify relay

- `ng build` green after each phase.
- Jest specs under `src/app` green (chart-view TI specs updated to the new URL).

## Risks / open seams

- `company-logo-gallery` may be referenced from shared components/nav — the sweep must catch templates, not just .ts files.
- Another session owns `fe-common-app.ts`'s function map region (#274 may add an entry) — merge, don't overwrite.
- The TI repoint is a one-line map change but a two-party deploy order — BE-3a must be confirmed live before this ships.
