# Surface Auth Audit — Partner vs Internal API Surfaces

Read-only audit of every exported HTTPS endpoint in `functions/src/index.ts`, checked
against the canonical model in `CONTEXT.md` → "Partner Surface vs Internal Surface".

**Date:** 2026-11-28
**Method:** static read of `functions/src` + `docs/partner/*`. IAM bindings and secret
values are deployment state and were not verifiable from code; where a control depends
on manual post-deploy IAM (e.g. `roles/run.invoker` lockdown), that dependency is
called out rather than assumed.

---

## Canonical model (restated)

| Surface | Naming | Auth | CORS | Caller |
|---|---|---|---|---|
| Partner | `partner*` | GCP SA OIDC token → `ALLOWED_SERVICE_ACCOUNT_EMAILS` + `EXPECTED_GOOGLE_AUDIENCE` + `roles/run.invoker`. Options-data endpoints also gate `optionsEnabled` → 403 `OPTIONS_NOT_ENABLED`. | None | ST backend, ops SAs, maintenance-bot |
| Internal | bare-named | `withCors` + `authenticateRequest` (Firebase `verifyIdToken`) | `withCors` allowlist | Signed-in users of SA's own Angular app |
| Reference pair | `partnerIvMetricsV2` / `getIvMetricsV2` | thin auth shells over shared seam `v2/symbol-metrics/services/iv-metrics-query.ts` | — | — |

A third, informal model exists in the tree and is inventoried below for completeness:
operator `x-admin-secret` triggers, and three unauthenticated "dev-only" HTTP entry
points.

## Auth helpers found

- `authenticateRequest` (`v2/utils/utils.ts:353`) — Firebase ID token only; sets CORS headers on error.
- `authenticateRequestEither` (`v2/utils/utils.ts:494`) — sniffs JWT `iss`/`aud`: Google OIDC (tokeninfo verify + `ALLOWED_SERVICE_ACCOUNT_EMAILS`, optional `EXPECTED_GOOGLE_AUDIENCE` `aud` check) **or** Firebase `verifyIdToken`. Returns `{serviceAccountEmail}` for OIDC, decoded token for Firebase — callers distinguish by `'serviceAccountEmail' in authResult`.
- `requireAdminSecret` (`v2/common/http-admin.ts`) — `x-admin-secret` header vs `defineSecret` value → `401` on reject. Single guard for every ops trigger (converged in Task #306).
- Gateway origin check — `alphaVantageApiV2`/`benzingaApiV2` reject when `Origin` is absent or not in `ALLOWED_ORIGINS`. **Not a credential** — Origin is a client-controlled header.
- Callable auth — `onCall` + `request.auth` check; `storageFileViewer` additionally requires the `admin` custom claim.

---

## Endpoint inventory

### Partner surface (`partner*`, `onRequest`)

"either+SA" = `authenticateRequestEither` followed by `'serviceAccountEmail' in authResult` → Firebase tokens get 403. "either→Firebase OK" = dual-auth with no SA check.

| Function | Auth (code) | CORS | Gate | Declared caller | Verdict |
|---|---|---|---|---|---|
| `partnerTimeSeriesV2` | either → **Firebase OK** | `withCors` | none | Inventory: dual-auth | **Mismatch** — accepts Firebase; no browser caller identified; comment claims "server-to-server only" |
| `partnerListTrackedSymbolsV2` | either → **Firebase OK** | `withCors` | none (`optionsEnabled` is a filter param, not a gate) | Inventory: dual-auth | **Mismatch** — internal sibling `listSymbolsV2` already exists; partner shell should be SA-only |
| `partnerMarketHolidays` | either → **Firebase OK** | `withCors` | none | Inventory: dual-auth | **Mismatch** — no browser caller identified |
| `partnerIntradaySnapshotV2` | either → **Firebase OK** | `withCors` | none | Inventory: "SA-only" | **Doc↔code mismatch** — code logs `firebase-user` requester; inventory doc is wrong |
| `partnerCompanyOverviewV2` | either → **Firebase OK** | `withCors` | none (missing doc → 404) | Inventory: "SA-only" | **Doc↔code mismatch** — same as above |
| `partnerTechnicalIndicatorsV2` | either → **Firebase OK** + audience-required | `withCors` | tracked → 404 | Inventory: "SA-only"; code comment cites PRD-av-endpoints-hilbert-fe | **Wrong shell** — SA Angular app calls it from the browser (`fe-common-app.ts`); should be a bare-named internal endpoint (+ optionally an SA-only partner sibling) |
| `partnerHistoricalOptionsV2` | either + **SA required** + audience-required | none (no OPTIONS handling) | tracked → 404; **no `optionsEnabled`** | SA-only | Near-conformant — SA check present, but gate diverges from options-data siblings (live AV fetch; see F8) |
| `partnerHistoricalOptionsContractV2` | either + **SA required** | none | tracked + `optionsEnabled` → 403 | SA-only | Conformant (inventory "QQQ, TQQQ only" row is stale — gate migrated to `optionsEnabled` in Task #150) |
| `partnerListContractsV2` | either + **SA required** | none | `optionsEnabled` → 403 | SA-only | Conformant (doc stale as above) |
| `partnerContractCatalogV2` | either + **SA required** | none | `optionsEnabled` → 403 | SA-only | Conformant (doc stale as above) |
| `partnerContractAvailabilityV1` | either + **SA required** | none | `optionsEnabled` → 403 | SA-only | Conformant |
| `partnerIvMetricsV2` | either + **SA required** + audience-required | none | tracked → 404 + `optionsEnabled` → 403 `OPTIONS_NOT_ENABLED` | SA-only | Conformant — reference implementation |
| `partnerIvRankV2` | either + **SA required** + audience-required | none | `iv-rank-latest` membership (≈ enabled set) | SA-only | Conformant |
| `partnerOptionsDeltaPicksV1` | either + **SA required** | none | `optionsEnabled` → 403 | SA-only | Conformant |
| `partnerSpreadTimeSeries` | either + **SA required** | none | **`ALLOWED_SYMBOLS` (QQQ/TQQQ)** — not `optionsEnabled` | SA-only | Gate divergence — see F8 |
| `partnerSpreadTimeSeriesBatch` | either + **SA required** | none | **`ALLOWED_SYMBOLS` (QQQ/TQQQ)** | SA-only | Gate divergence — see F8 |
| `partnerDataReadyPublishV2` | either → **Firebase OK** — and effectively Firebase-*only*: no `functionOptions`/`secrets` are declared, so `ALLOWED_SERVICE_ACCOUNT_EMAILS`/`EXPECTED_GOOGLE_AUDIENCE` are never mounted and the OIDC path always fails | manual OPTIONS + `ACAO: *` | none | Internal ops (inventory) | **Violation** — any signed-in Firebase user can publish partner Data-Ready Pub/Sub events; SA auth is dead code (F3) |

### Internal surface (bare-named, `onRequest`)

| Function | Auth | CORS | Gate | Declared caller | Verdict |
|---|---|---|---|---|---|
| `alphaVantageApiV2` | **NONE** — `Origin ∈ ALLOWED_ORIGINS` only | `withCors` | none | SA app + partner-app browsers (discovery doc: "browser-facing, origin-restricted") | **Violation** — unauthenticated upstream proxy (F2) |
| `benzingaApiV2` | **NONE** — `Origin ∈ ALLOWED_ORIGINS` only | `withCors` | none | same | **Violation** — same (F2) |
| `listSymbolsV2` | `authenticateRequest` | `withCors` | none | SA app (symbol-manager, health filters) | Conformant |
| `getSymbolDetailsV2` | `authenticateRequest` | `withCors` | none | SA app (symbol-input-form) | Conformant |
| `getIvMetricsV2` | `authenticateRequest` | `withCors` | tracked → 404; no `optionsEnabled` (empty rows by design) | SA app | Conformant — reference implementation |

### Internal ops (`onRequest`, bare-named, dual-auth)

| Function | Auth | CORS | Caller | Verdict |
|---|---|---|---|---|
| `getHealthSummary`, `getRequestLogs`, `getHealthMetrics`, `getSymbolStatusV2`, `getSymbolMetricsV2` | `authenticateRequestEither` | `withCors` | SA app health dashboard (browser) | Acceptable-ish — dual-auth with no identified SA caller; either document ops-SA callers or drop to `authenticateRequest` (F5 note) |
| `getSymbolStatus`, `getSymbolMetrics` (non-V2) | `authenticateRequestEither` | `withCors` | — | Dead code — defined in `health-metrics.function.ts`, never exported from `index.ts` |

### Admin / dev HTTP triggers (`onRequest`)

| Function | Auth | CORS | Verdict |
|---|---|---|---|
| `triggerFullBackfillJobs` | `requireAdminSecret` (`ARCHIVE_FULL_BACKFILL_ADMIN_SECRET`) | none | Converged Task #306 — `defineSecret` mount |
| `triggerHistoricalOptionsPilot` | `requireAdminSecret` (`HISTORICAL_OPTIONS_PILOT_ADMIN_SECRET`) | `withCors` | Converged Task #306 |
| `triggerHistoricalOptionsTimeSeriesBuild` | `requireAdminSecret` (`HISTORICAL_OPTIONS_TIME_SERIES_ADMIN_SECRET`) | `withCors` | Converged Task #306 |
| `triggerDeltaPickMaterialize` | `requireAdminSecret` (`HISTORICAL_OPTIONS_PICK_MATERIALIZE_ADMIN_SECRET`) | `withCors` | Converged Task #306 |
| `getHistoricalOptionsCorpusCoverage` | `requireAdminSecret` (`HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET`) | `withCors` | Consistent third model |
| `backfillSwingSets` | `requireAdminSecret` (`SWING_SET_ADMIN_SECRET`) | `withCors` | Consistent third model |
| `processTimeSeriesJobDev` | **NONE** | none | **Violation if deployed** — "dev only" comment, no code guard (F4) |
| `runIntradaySnapshotDev` | **NONE** | none | **Violation if deployed** (F4) |
| `processIntradaySnapshotJobDev` | **NONE** | none | **Violation if deployed** (F4) |

### Callables (`onCall` — noted separately)

| Function | Auth | Caller | Verdict |
|---|---|---|---|
| `saveTrackedSymbol` | `request.auth` required | SA app (internal enrollment — intended per CONTEXT.md) | Conformant |
| `bulkImportSymbolsV2` | **NO `request.auth` check at all** | SA app admin view | **Violation** — unauthenticated writes + upstream AV calls (F1) |
| `setOptionsEnabledV2` | `request.auth.uid` required; **no admin claim** | SA app curation toggle | Weak — comment documents "any authenticated caller could technically invoke it"; drives corpus-seeding cost (F10) |
| `listCollections` | `request.auth` required | SA app admin dashboard | Weak — any signed-in user can enumerate arbitrary Firestore collections |
| `storageFileViewer` | `request.auth` + `admin` custom claim | SA app admin page | Conformant — the only role-gated callable |

### Non-HTTP exports (skipped per scope)

`onSchedule`: refreshers, watchdogs, schedulers, heartbeat publisher, corpus nightly/sweep/reconcile, health-metric schedulers, run-doc cleanup, `requestBenzingaNews`. `onTaskDispatched`: all `*Task` workers. `onDocumentCreated`: `onSymbolAdded`, `onSymbolReady`, `onOpsAlertSms`, `onDailyAdjustedFinalizedPublish`. `_updateAllDailyTimeSeriesBulk` is defined but underscore-prefixed and not exported.

---

## Findings (ordered by severity)

### F1 — `bulkImportSymbolsV2` callable has no authentication check
`functions/src/v2/alpha-vantage/bulk-import/bulk-import-symbols.function.ts` never
reads `request.auth`. `onCall` endpoints are publicly reachable; an unauthenticated
caller can submit `items[]`, triggering SYMBOL_SEARCH upstream calls (quota/cost),
Firestore writes to `tracked-symbols`/import-queue, and the `onSymbolAdded` onboarding
fan-out. Its sibling `saveTrackedSymbol` checks `request.auth`.
**Recommend:** add `if (!request.auth) throw new HttpsError('unauthenticated', …)`;
given it is an admin-view operation, consider the `admin` custom claim used by
`storageFileViewer`.

### F2 — `alphaVantageApiV2` / `benzingaApiV2` gateways have no credential at all
Both handlers gate solely on `Origin ∈ ALLOWED_ORIGINS`
(`alpha-vantage-gateway.ts:28`, `benzinga-gateway.ts:28`). Origin is a
client-controlled header — `curl -H "Origin: https://savantapi.com"` passes. These are
public proxies to the AV/BZ APIs on the server's key: quota/cost exposure plus free
read of whatever the gateways serve. The deliberate design is documented
(`partner-discovery.md` lists earnings endpoints as "browser-facing,
origin-restricted"), and `ALLOWED_ORIGINS` includes partner-app domains — i.e. partner
*frontends* call these browser-to-function, a third caller environment the canonical
model doesn't cover (partner browsers can't mint SA OIDC; whether they hold Firebase
users on this project is unclear).
**Recommend:** decide the model, then implement it — either partner frontends sign
into this Firebase project and the gateways use `authenticateRequest` like the rest of
the internal surface, or the gateway is explicitly documented as a third
public-but-origin-checked surface with compensating controls (rate limiting, usage
alerts). Do not present the Origin check as authorization in docs or comments.

### F3 — `partnerDataReadyPublishV2`: Firebase users can publish partner Pub/Sub events
POST endpoint, dual-auth, no `serviceAccountEmail` check; on success it calls
`enqueueDataReadyInternal` → real Pub/Sub fan-out to ST subscribers. Any signed-in SA
user can forge Data-Ready notifications. It also hand-rolls OPTIONS handling with
`setCorsHeaders` → `Access-Control-Allow-Origin: *` (wider than `withCors`' allowlist).

Worse in effect than it looks: the function is declared `onRequest(handler)` with **no
`functionOptions` at all** — so the `ALLOWED_SERVICE_ACCOUNT_EMAILS` and
`EXPECTED_GOOGLE_AUDIENCE` secrets are never mounted. `allowedServiceAccountsSecret
.value()` throws → caught → empty allowlist → the OIDC branch can never succeed. In
practice this endpoint is Firebase-only: the "partner" credential path is dead code,
and the only working auth is the internal one — on a partner write endpoint.
**Recommend:** require the `serviceAccountEmail` check *and* mount the secrets via
`functionOptions` (align with the SA-only partner group), or move it behind
`x-admin-secret` as a pure ops trigger.

### F4 — Three exported "dev only" `onRequest` functions have no auth and no guard
`processTimeSeriesJobDev`, `runIntradaySnapshotDev`, `processIntradaySnapshotJobDev`
carry "Do NOT expose this in production" comments but are exported for deploy in
`index.ts:129–132` with no `FUNCTIONS_EMULATOR` check and no `invoker` option (no
function in the codebase sets one — public invoker is the default; IAM lockdown is a
manual post-deploy step per `partner-auth-and-audience.md`). If deployed without
manual IAM, anonymous callers can enqueue pipeline jobs → upstream API spend +
Firestore writes.
**Recommend:** un-export them, or add an emulator/env guard (`FUNCTIONS_EMULATOR ===
'true'` else 404), or `x-admin-secret` like the other triggers.

### F5 — Partner endpoints that accept Firebase with no identified browser caller
Seven `partner*` endpoints skip the `serviceAccountEmail` check:
`partnerTimeSeriesV2`, `partnerListTrackedSymbolsV2`, `partnerMarketHolidays`,
`partnerIntradaySnapshotV2`, `partnerCompanyOverviewV2`,
`partnerTechnicalIndicatorsV2`, `partnerDataReadyPublishV2` (F3 separately). The SA
Angular app's function map (`fe-common-app.ts`) references **only**
`partnerTechnicalIndicatorsV2` — so the other five read endpoints accept Firebase
tokens with no current internal caller, pure attack-surface widening vs the model. In-code
comments on three of them claim "Server-to-server only" while accepting Firebase —
self-contradictory. `partner-auth-and-audience.md` states "Do not call these
endpoints from browsers; this is strictly backend-to-backend" — contradicted by code.
**Recommend:** per endpoint, either (a) add the `serviceAccountEmail` check (SA-only,
model-conformant), or (b) if a browser caller is intended, split into a bare-named
internal shell + SA-only partner shell over a shared service — the
`getIvMetricsV2`/`partnerIvMetricsV2` pattern.

### F6 — `partnerTechnicalIndicatorsV2` is an internal endpoint wearing a partner shell
The SA app's chart-view calls it browser-direct with Firebase ID tokens
(`technical-indicators.service.ts`, `fe-common-app.ts`), deliberately per
PRD-av-endpoints-hilbert-fe. Under the naming convention that encodes the caller
environment, this is a bare-named internal endpoint; keeping it `partner*` guarantees
the next partner endpoint copied from it inherits the wrong auth posture.
**Recommend:** expose `getTechnicalIndicatorsV2` (Firebase) and keep/split an
SA-only `partnerTechnicalIndicatorsV2` over the shared service; update the Angular
URL map.

### F7 — `EXPECTED_GOOGLE_AUDIENCE` enforcement is inconsistent (fail-open vs fail-closed)
Four endpoints fail closed (500) when the audience secret is empty:
`partnerHistoricalOptionsV2`, `partnerIvMetricsV2`, `partnerIvRankV2`,
`partnerTechnicalIndicatorsV2`. Everywhere else `authenticateRequestEither` treats an
empty `EXPECTED_GOOGLE_AUDIENCE` as "no audience enforcement" — an allowlisted SA's
OIDC token minted for a *different* audience is accepted (token confusion). The
inventory doc claims all partner endpoints require the secret.
**Recommend:** enforce `aud` inside `authenticateRequestEither` unconditionally for
the Google branch (fail closed when unset), or add the `hasExpectedGoogleAudience`
guard to every partner handler.

### F8 — Options-data gating diverges between siblings
- `partnerSpreadTimeSeries`/`…Batch` still gate on static `ALLOWED_SYMBOLS`
  (`{QQQ,TQQQ}` via `spread-validator.utils.ts`) while the other corpus endpoints
  migrated to `optionsEnabled` (Task #150). Enable a new symbol and catalog/contract
  endpoints serve it but spreads 400 — inverse of the intended set semantics.
- `partnerHistoricalOptionsV2` gates on tracked-ness only, no `optionsEnabled` — it
  live-fetches upstream AV rather than reading the curated corpus, so arguably
  deliberate, but it diverges from the model's "options-data endpoints gate
  `optionsEnabled`" and from its siblings.
- `partnerIvRankV2` gates via `iv-rank-latest` membership — an *indirect* optionsEnabled
  gate; consistent in effect, worth a comment since it reads differently.
**Recommend:** migrate the spread validator to the `optionsEnabled` gate; document
(or add) the gate choice on `partnerHistoricalOptionsV2`.

### F9 — Documentation drift vs code
- `partner-endpoint-inventory.md` lists `partnerSwingSetsV2` as deployed (and the auth
  doc's deploy checklist deploys it) — **the function does not exist** in
  `functions/src`. Ghost endpoint.
- Inventory "Auth" column claims SA-only for `partnerIntradaySnapshotV2`,
  `partnerCompanyOverviewV2`, `partnerTechnicalIndicatorsV2` — all three accept
  Firebase today.
- Inventory still says "QQQ, TQQQ only" for `partnerHistoricalOptionsContractV2`,
  `partnerListContractsV2`, `partnerContractCatalogV2` — those migrated to
  `optionsEnabled` (Task #150); only the spreads remain ALLOWED_SYMBOLS-scoped.
- `partnerAddTrackedSymbolV2` (CONTEXT.md enrollment path, Topic #274 PRD) is not yet
  implemented; the PRD specifies `authenticateRequestEither` — a **mutation**
  endpoint accepting Firebase users. Align it with SA-only (or at minimum the
  `serviceAccountEmail` check) before implementation, since `saveTrackedSymbol`
  already covers the internal enrollment path.
**Recommend:** fix the inventory rows; delete or implement `partnerSwingSetsV2`;
amend the #274 PRD auth line to SA-required.

### F10 — Privileged writes reachable by any signed-in user
`setOptionsEnabledV2` (curation toggle that drives corpus seeding / IV-rank cleanup —
real cost) and `listCollections` (arbitrary Firestore collection enumeration) require
only a valid Firebase token. The set-options file documents this as an accepted risk
("admin-only in practice"). `storageFileViewer` shows the `admin` custom-claim pattern
already exists.
**Recommend:** add the `admin` claim check to `setOptionsEnabledV2` (and
`bulkImportSymbolsV2`/`listCollections` if they are genuinely admin-view tools).

### F11 — Minor / cosmetic
- `authenticateRequestEither` and `handleApiError` call `setCorsHeaders` →
  `Access-Control-Allow-Origin: *` on error responses — including on the ten partner
  endpoints that deliberately omit `withCors`. Not exploitable (success responses
  lack the headers and preflight fails), but inconsistent.
- `getSymbolStatus`/`getSymbolMetrics` (non-V2) are dead code — defined, never
  exported.
- `withCors` dynamically allows *any* `*.hosted.app` origin — acceptable while
  Firebase tokens are the credential, worth knowing if partner surfaces ever serve
  browsers.
- Comment hygiene: three partner handlers say "Server-to-server only" on lines that
  accept Firebase tokens.

---

## Consistency analysis — generational drift

The variation is not random; it is generational. Newer endpoints were built with
DI seams and per-handler SA checks; older ones kept the loose dual-auth shell;
no migration pass ever closed the gap. Five axes where one convention should exist:

1. **Auth enforcement lives per-handler, not in the shell.** All 17 partner endpoints
   call `authenticateRequestEither`, but only ~10 follow it with the
   `serviceAccountEmail` check. "Partner = OIDC-only" is copy-pasted boilerplate —
   whether an endpoint is SA-only or internal-reachable depends on whether the author
   remembered the check. This is the root mechanism of the drift.
2. **Three CORS postures for one family.** `withCors` on 6 endpoints, none on 10,
   hand-rolled OPTIONS + `ACAO:*` on `partnerDataReadyPublishV2`. Even the "no CORS"
   endpoints aren't honestly CORS-free: `authenticateRequestEither` and
   `handleApiError` emit `Access-Control-Allow-Origin: *` on error paths everywhere.
3. **`EXPECTED_GOOGLE_AUDIENCE` means two things.** Four endpoints fail closed (500)
   when the secret is empty; the rest inherit fail-open "skip the aud check" from
   `authenticateRequestEither`. Same config, opposite semantics per handler.
4. **Four gate mechanisms for one concept.** "Is this symbol in the options set" is
   answered by `optionsEnabled` → 403 (7 endpoints), static `ALLOWED_SYMBOLS`
   (2 spreads), tracked-only (`partnerHistoricalOptionsV2`), and `iv-rank-latest`
   membership (`partnerIvRankV2`).
5. **Shared seams exist but adoption is partial.** `partner-handler-base`,
   `iv-metrics-query`, `sendPartnerError`, `requireAdminSecret` — yet older partners
   are closed handlers with inline method/OPTIONS checks, two admin triggers carry
   private copies of the secret guard, `triggerFullBackfillJobs` reads `process.env`
   where siblings use `defineSecret`, and `partnerDataReadyPublishV2` doesn't even
   mount the auth secrets (see F3).

**Direction:** make conformance structural, not remembered — an OIDC-only
`authenticateServiceAccount` helper for the partner family, one CORS posture per
family, one `requireOptionsEnabled` gate, one secrets mount, one error-shape util.
Then a new endpoint can't silently inherit the wrong posture.

---

## Recommendations summary

1. **Add `request.auth` to `bulkImportSymbolsV2`** (F1) — unauthenticated write path.
2. **Resolve the gateways** (F2) — real credential or documented public surface.
3. **SA-check `partnerDataReadyPublishV2` + mount its auth secrets** (F3) — write
   side-effect currently behind internal auth only; OIDC path is dead code.
4. **Guard or un-export the three dev HTTP functions** (F4).
5. **Decide SA-only vs internal-shell for the five dual-auth partner reads** (F5/F6).
6. **Make `EXPECTED_GOOGLE_AUDIENCE` fail-closed everywhere** (F7).
7. **Migrate spread gate to `optionsEnabled`; document `partnerHistoricalOptionsV2`'s gate** (F8).
8. **Fix inventory docs; remove `partnerSwingSetsV2` or implement it; set #274 PRD auth to SA-only** (F9).
9. **Add `admin` claim to `setOptionsEnabledV2`** (F10).
10. **Consider a dedicated `authenticateServiceAccount` helper** — the
    either-then-check pattern works but invites future drift (a forgotten
    `serviceAccountEmail` check silently widens a partner endpoint to internal auth);
    an OIDC-only helper makes the partner shell honest by construction.

---

## Model conformance summary

- **Internal surface:** mostly conformant — `listSymbolsV2`, `getSymbolDetailsV2`,
  `getIvMetricsV2` match the model exactly. The two gateways (`alphaVantageApiV2`,
  `benzingaApiV2`) are the surface's worst offenders: no credential at all.
- **Partner surface:** 10 of 17 endpoints enforce SA-only in effect (either-auth +
  `serviceAccountEmail` check) and are conformant or near-conformant; 7 accept
  Firebase tokens, of which one has write side-effects (`partnerDataReadyPublishV2`),
  one is a real internal endpoint in disguise (`partnerTechnicalIndicatorsV2`), and
  five have no identified browser caller. `authenticateRequestEither` is used on all
  17 — the right seam, but the model's "OIDC-only" property is enforced per-handler
  rather than by the helper, which is how the drift happened.
- **Options-data gating:** mostly `optionsEnabled` (7 endpoints); spreads still on the
  legacy `ALLOWED_SYMBOLS` list; `partnerHistoricalOptionsV2` on tracked-only.
- **Admin surface:** a consistent third model (`x-admin-secret`) on 6 triggers;
  three dev triggers have no guard at all.
- **Callables:** conformant except `bulkImportSymbolsV2` (no auth) and
  `setOptionsEnabledV2` (no role gate on a cost-driving write).
- **Docs:** inventory and auth docs are stale in at least four places, including one
  nonexistent endpoint presented as deployed.
