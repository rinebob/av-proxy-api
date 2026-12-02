**Topic:** API Audit and Remediation  
**Topic Slug:** api-audit-fix  
**Thread:** Auth Surface Remediation  
**Thread Slug:** auth-surface-remediation  
**Issue:** #292  
**Thread Parent:** #291  
**Topic Parent:** #290  
**Domain:** OPS  
**Type:** PRD  
**Status:** Approved  
**Created:** 2026-11-29  
**Last Updated:** 2026-11-29  

# PRD: Auth Surface Remediation

## Problem Statement

The service's API surface auth model is canonically defined — **partner** endpoints authenticate GCP service-account OIDC tokens, **internal** endpoints authenticate Firebase browser users, **ops** triggers authenticate a shared admin secret — but conformance lives in per-handler boilerplate and has drifted. A read-only audit (`docs/partner/surface-auth-audit.md`) found:

- A callable (`bulkImportSymbolsV2`) with **no `request.auth` check at all** — anyone on the internet can bulk-enroll symbols, burning provider quota and fanning out onboarding pipelines.
- Two proxy gateways (`alphaVantageApiV2`, `benzingaApiV2`) guarded only by a spoofable `Origin` header — effectively public passthroughs on the server's provider key.
- A partner **write** endpoint (`partnerDataReadyPublishV2`) that accepts Firebase user tokens *and* never mounts its auth secrets — its OIDC path is dead code, so it is effectively a public-authenticated Pub/Sub forge.
- Three `*Dev` HTTP entry points into production job pipelines, deployed unguarded.
- Five partner read endpoints accepting Firebase tokens with **no identified browser caller** — pure attack surface.
- `EXPECTED_GOOGLE_AUDIENCE` failing closed on only 4 endpoints; elsewhere an empty list silently disables the audience check (token-confusion risk).
- Four different gate mechanisms for "is this symbol options-enabled" across sibling endpoints.
- Two dead subsystems inflating the surface: the obsolete Benzinga pipeline and emulator scaffolding the team no longer uses.

The root cause is not seven missing checks — it is that the model is **opt-in**: every handler must remember to enforce it, so every new endpoint inherits whichever drift its author copied. Remediation must make conformance *structural*, not remembered.

## Solution

Make the three-surface model enforced by shared helpers and uniform shells, fix every drifted endpoint, and delete the dead surface area.

### Stream A — Structural auth/gating helpers

- A new **`authenticateServiceAccount`** helper: OIDC-only, allowlist enforcement (`ALLOWED_SERVICE_ACCOUNT_EMAILS`) inside the helper, `EXPECTED_GOOGLE_AUDIENCE` **fail-closed** (empty config is an error, never "skip the check"). Returns a typed service-account principal or rejects uniformly — no Firebase path exists inside it.
- A shared **`requireOptionsEnabled`** gate so all options-data endpoints answer "is this symbol enabled" the same way.
- Uniform ops-surface enforcement: the shared `requireAdminSecret` guard + `defineSecret` (not `process.env`) on every ops trigger.

### Stream B — Endpoint conformance

- **15 partner endpoints → SA-only** via `authenticateServiceAccount` (including the 5 dual-auth reads — verified: no browser caller exists; ST calls them via OIDC today).
- **`partnerTechnicalIndicatorsV2` splits**: a new internal `getTechnicalIndicatorsV2` (Firebase + `withCors`) serves the Angular chart caller; the partner shell becomes SA-only.
- **`partnerDataReadyPublishV2`** → mount the auth secrets + SA-only.
- **`alphaVantageApiV2`** → internal surface (Firebase `authenticateRequest` + `withCors`). Its only caller is SA's own Angular app.
- **`bulkImportSymbolsV2`** → admin-claim gated (no caller exists in the app — it stays callable for operators, not the internet).
- **`setOptionsEnabledV2`** → admin custom-claim check (the `storageFileViewer` pattern).
- **Spread endpoints** → migrate off the static `ALLOWED_SYMBOLS` list onto `optionsEnabled` via the shared gate, matching siblings.
- Partner surface CORS posture unified: server-to-server endpoints carry no browser CORS (and error responses stop leaking `Access-Control-Allow-Origin: *`).

### Stream C — Dead surface removal

- **Retire the Benzinga pipeline** (obsolete): the `functions/src/v2/benzinga/` tree, its three exports (`benzingaApiV2`, `refreshBenzingaCalendarDataV2`, `requestBenzingaNews`), the Angular `feat/bz-calendar-view` feature and `fe-common-bz*` plumbing, BZ secrets, scheduled jobs, and docs.
- **Remove emulator constructs** (unused by the team): the three `*Dev` HTTP endpoints, `FUNCTIONS_EMULATOR` branches, the `index.ts` env-loader, emulator npm scripts, and `firebase.json` emulator config.

### Stream D — Docs + verification

- Fix `partner-endpoint-inventory.md` drift (ghost `partnerSwingSetsV2`, stale auth/gate rows) and refresh the auth-model docs.
- Verify IAM invoker posture on the formerly-unauthenticated functions; report any public invoker for lockdown.
- `npx tsc --noEmit` + `npx jest` green.

## System Context

```mermaid
flowchart LR
    subgraph Callers
        ST[ST backend<br/>rel-str-partner-caller-prod]
        OPS[Ops SAs / maintenance-bot]
        APP[SA Angular app<br/>browser users]
        OPER[Operators<br/>admin secret]
    end

    subgraph Surfaces
        P[Partner surface<br/>authenticateServiceAccount<br/>OIDC-only]
        I[Internal surface<br/>authenticateRequest + withCors<br/>Firebase]
        O[Ops surface<br/>requireAdminSecret]
    end

    subgraph Domain
        SEAM[Shared domain seams<br/>iv-metrics-query, retrieval services, gates]
    end

    ST -->|OIDC token| P
    OPS -->|OIDC token| P
    APP -->|Firebase ID token| I
    OPER -->|x-admin-secret| O
    P --> SEAM
    I --> SEAM
    O --> SEAM
```

## User Stories

### US-1 — ST backend reads partner data

As the ST backend, I want to call every `partner*` endpoint with my allowlisted service-account OIDC token, so that my integration keeps working unchanged after the auth model is enforced.

*Acceptance criteria:*
- An OIDC token minted by `rel-str-partner-caller-prod` (audience in `EXPECTED_GOOGLE_AUDIENCE`) receives 2xx from every partner endpoint that was reachable before.
- The same request *without* a token, or with a token from a non-allowlisted SA, receives 401/403.

### US-2 — Signed-in app user reads internal data

As a signed-in user of the SA Angular app, I want the bare-named endpoints (including the new `getTechnicalIndicatorsV2`) to accept my Firebase ID token, so that the app's views keep working.

*Acceptance criteria:*
- `getIvMetricsV2`, `listSymbolsV2`, `getSymbolDetailsV2`, `getTechnicalIndicatorsV2`, health-metrics endpoints, and `alphaVantageApiV2` return 2xx for a valid Firebase ID token and 401 without one.
- CORS behavior matches the existing internal-surface convention.

### US-3 — Firebase tokens cannot cross to the partner surface

As a service owner, I want every `partner*` endpoint to reject Firebase user tokens, so that a browser credential can never reach server-to-server data or write paths.

*Acceptance criteria:*
- A valid Firebase ID token sent to any `partner*` endpoint receives 403 with a service-account-required error — including `partnerTimeSeriesV2`, `partnerListTrackedSymbolsV2`, `partnerMarketHolidays`, `partnerCompanyOverviewV2`, `partnerIntradaySnapshotV2`, and `partnerDataReadyPublishV2`.
- `partnerDataReadyPublishV2` with a valid allowlisted OIDC token publishes successfully (secrets mounted, path exercised).

### US-4 — Anonymous callers get nothing

As a service owner, I want every endpoint to reject unauthenticated requests, so that no public caller can spend provider quota, write data, or trigger pipelines.

*Acceptance criteria:*
- `bulkImportSymbolsV2` rejects callers without an authenticated admin user.
- `alphaVantageApiV2` rejects unauthenticated requests (Origin header alone is not sufficient).
- The `*Dev` HTTP endpoints and `benzingaApiV2` no longer exist (404).
- IAM verification confirms no function is publicly invocable that shouldn't be.

### US-5 — Operators run ops triggers uniformly

As an operator, I want every ops trigger to authenticate the same way, so that runbooks and scripts work identically across backfills, corpus pilots, and coverage reports.

*Acceptance criteria:*
- All `x-admin-secret` triggers use the shared `requireAdminSecret` guard; no private copies remain.
- All ops triggers resolve the secret via `defineSecret`, not `process.env`.

### US-6 — A new partner endpoint is conformant by construction

As a maintainer, I want SA-only enforcement to come from the shared helper, so that a new partner endpoint cannot accidentally accept Firebase tokens.

*Acceptance criteria:*
- `authenticateServiceAccount` performs allowlist + audience validation internally; handlers cannot opt out of either check.
- With `EXPECTED_GOOGLE_AUDIENCE` empty, the helper fails closed (5xx/401, never silent acceptance).

### US-7 — Options gating is consistent across siblings

As the ST backend, I want every options-data endpoint to gate on `optionsEnabled` the same way, so that enabling a symbol produces uniform behavior.

*Acceptance criteria:*
- Spread endpoints return `403 OPTIONS_NOT_ENABLED` for disabled symbols — same code and shape as `partnerIvMetricsV2` et al.
- No endpoint consults a static `ALLOWED_SYMBOLS` list for the options gate.

### US-8 — The codebase contains no dead surface

As a maintainer, I want obsolete subsystems removed, so that the exported surface is exactly the supported surface.

*Acceptance criteria:*
- No `benzingaApiV2`, `refreshBenzingaCalendarDataV2`, or `requestBenzingaNews` export exists; `functions/src/v2/benzinga/` is gone; the Angular `bz-calendar-view` feature and BZ plumbing are removed.
- No `*Dev` HTTP endpoints, `FUNCTIONS_EMULATOR` branches, `index.ts` env-loader, or emulator npm scripts/`firebase.json` config remain.
- `npx tsc --noEmit` and `npx jest` pass after the removals.

## Implementation Decisions

### Auth helpers

- `authenticateServiceAccount` (new, in the partner/auth utils area): extracts Bearer token, verifies via Google tokeninfo, checks principal against `ALLOWED_SERVICE_ACCOUNT_EMAILS`, checks `aud` against `EXPECTED_GOOGLE_AUDIENCE` with **fail-closed** semantics (empty audience config rejects, does not skip). Returns the service-account principal or sends a uniform 401/403 via `sendPartnerError`.
- `authenticateRequestEither` is retired once migration completes — if it has no remaining callers it is deleted rather than left as a footgun.
- `requireAdminSecret` becomes the only admin guard; the two private copies in ops trigger files are removed. All ops triggers use `defineSecret`.
- `requireOptionsEnabled` (new shared gate) replaces the four divergent mechanisms on partner options-data endpoints; `ALLOWED_SYMBOLS` is deleted.

### Endpoint changes

- The 15 partner endpoints migrate: `authenticateRequestEither` + optional `serviceAccountEmail` check → `authenticateServiceAccount`. No `withCors` on the partner surface.
- `partnerTechnicalIndicatorsV2` split: new `getTechnicalIndicatorsV2` (internal, Firebase) reuses the same domain service; the partner shell goes SA-only. Deploy order: new internal endpoint live → app release switching the function-map entry → partner shell tightened.
- `partnerDataReadyPublishV2`: declare `functionOptions` with `ALLOWED_SERVICE_ACCOUNT_EMAILS` + `EXPECTED_GOOGLE_AUDIENCE` so the secrets mount, then SA-only via the helper.
- `alphaVantageApiV2`: `authenticateRequest` + `withCors`; Origin check removed (subsumed by Firebase auth).
- `bulkImportSymbolsV2`: require `request.auth` + `admin` custom claim (same pattern as `storageFileViewer`).
- `setOptionsEnabledV2`: same admin-claim gate.

### Removals

- Benzinga: `functions/src/v2/benzinga/` tree; index.ts exports; `src/app/feat/bz-calendar-view/`; `fe-common-bz.ts`, `fe-common-bz-api.ts` and BZ entries in `fe-common-app.ts`/`fe-common-fn.ts`; `BENZINGA_API_KEY` secret; any Cloud Scheduler jobs for BZ refresh; BZ docs.
- Emulator: `processTimeSeriesJobDev`, `runIntradaySnapshotDev`, `processIntradaySnapshotJobDev`; the `FUNCTIONS_EMULATOR` env-loader block at the top of `index.ts` and all `FUNCTIONS_EMULATOR` branches; `local-dev.env` loading; `emulators:*` npm scripts, `dev:emu`, `serve`; `firebase.json` emulators config; `.firebase/emulator-data`.

### Verification

- `cd functions && npx tsc --noEmit`, `npx jest` after each stream.
- Post-deploy: confirm `roles/run.invoker` posture on previously unauthenticated functions (the "don't expose in prod" comment was never a control).
- Operator accounts used for `bulkImportSymbolsV2`/`setOptionsEnabledV2` must hold the `admin` custom claim before deploy (verify provisioning — `storageFileViewer` already relies on it).

## Testing Decisions

### Auth helper

- New unit tests for `authenticateServiceAccount`: OIDC success, Firebase token rejected, non-allowlisted SA rejected, empty `EXPECTED_GOOGLE_AUDIENCE` fails closed, malformed/missing Bearer rejected. Mock the tokeninfo call — test the helper's contract, not Google's.
- `requireOptionsEnabled`: enabled → pass-through, disabled → `OPTIONS_NOT_ENABLED` shape identical to existing partner errors.

### Endpoint shells

- Extend existing handler-test conventions: each migrated endpoint gets "Firebase token → 403" and "OIDC → success" cases. Prior art: existing partner endpoint specs and `utils` auth specs under `functions/tests`.
- Dev-endpoint and BZ removals: compile green + export surface grep (no dangling imports) — no behavioral tests for deleted code.

## Out of Scope

- **ST-side changes** — their OIDC calls are unaffected; no contract or payload changes.
- **New endpoints** — `partnerAddTrackedSymbolV2` (#274, separate Thread; its PRD was already amended to SA-only).
- **IAM policy changes** — this work verifies and reports invoker posture; lockdown is executed as an ops action, not in this codebase.
- **Firebase sign-up policy** — whether registration is open is a project-console decision, reported as a residual risk if open.
- **Data semantics** — no payload, gating-answer, or freshness changes beyond making the gates uniform.
- **Angular feature work** beyond BZ removal and the TI function-map swap.

## Technical Context

- The TI split is the only change requiring an app deploy: a window exists where both the partner shell and the new internal endpoint serve the chart view.
- `bulkImportSymbolsV2`/`setOptionsEnabledV2` depend on the `admin` custom claim being provisioned — deploy order must account for claim verification.
- Removing BZ scheduled jobs and the `BENZINGA_API_KEY` secret must follow the code-removal deploy, not precede it.
- Emulator removal deletes the `dev:emu` workflow — accepted explicitly (emulators unused for this work).
- Two IAM/Firebase unknowns remain severity inputs, not design inputs: public invoker state on previously unauthenticated functions, and whether Firebase sign-up is open. Both are checked during verification.

## Further Notes

### Reference sources

- Audit report with full endpoint table, findings F1–F9, and consistency analysis: `docs/partner/surface-auth-audit.md`
- Canonical model: `CONTEXT.md` glossary — Partner surface, Internal surface, Ops surface
- Terminology: "consumer" is retired — bare-named = internal, ST-as-caller = partner (rename applied 2026-11-29)
- Deploy procedure for partner endpoints: `.devin/workflows/deploy-partner-endpoint.md` (audience append, invoker grants, inventory update)
