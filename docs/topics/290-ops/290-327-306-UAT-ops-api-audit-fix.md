**Topic:** API Audit and Remediation  
**Topic Slug:** api-audit-fix  
**Thread:** Auth Surface Remediation  
**Thread Slug:** auth-surface-remediation  
**Issue:** #327  
**Thread Parent:** #291  
**Topic Parent:** #290  
**Task:** #306  
**Domain:** OPS  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-12-03  
**Last Updated:** 2026-12-03  

# UAT — BE: Ops-surface convergence — requireAdminSecret + defineSecret (#306)

## Scope
All 6 `x-admin-secret` ops triggers now gate through shared `requireAdminSecret` — private `isAdmin` copies deleted, `triggerFullBackfillJobs` migrated from `secrets:['NAME']` string-mount + `process.env` read to `defineSecret`, pilot's private `normalizeSymbols` converged to `normalizeSymbolList`. The guard contract changed: wrong/missing secret now returns **401 `{ok:false,error:'Unauthorized'}`** with `WWW-Authenticate: x-admin-secret` (was 403), compared via `timingSafeEqual`. Affected triggers: `triggerFullBackfillJobs`, `getHistoricalOptionsCorpusCoverage`, `triggerDeltaPickMaterialize`, `triggerHistoricalOptionsPilot`, `triggerHistoricalOptionsTimeSeriesBuild`, `backfillSwingSets`.

Task acceptance criteria:
1. All ops triggers call `requireAdminSecret`; private guard copies deleted
2. `triggerFullBackfillJobs` uses `defineSecret` like siblings
3. Wrong/missing secret → 401 on every ops trigger

Descoped items: real-secret 200-path live call — post-deploy only (sending a valid secret fires real backfill jobs). Covered by `api-audit-306.md`'s post-deploy run + the optional `HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET` env-gated positive probe on the zero-write coverage endpoint (same precedent as #305/#307 QA).

## Prerequisites
- Repo at the #306 working tree; `cd functions && npm run build` produces `lib/src/**` (fresh — required deleting poisoned `lib/tsconfig.tsbuildinfo`, see Findings).
- For the headless check: `FUNCTIONS_EMULATOR=true` + the 6 `*_ADMIN_SECRET` env vars set (defineSecret().value() reads process.env outside deployed runtime) + `FIRESTORE_EMULATOR_HOST=localhost:59999` so credential-less downstream Firestore calls fail fast instead of hanging.

## Getting to the feature
No UI — the feature is the auth shell on 6 ops Cloud Functions. Reach it via the compiled handlers (`lib/src/v2/**/*.http.js`) or, post-deploy, `https://{fn-lowercase}-lsluydmucq-uc.a.run.app`.

## Automated evidence (executed this session)
- `cd functions; npx jest` — **130 suites / 1594 tests green**
- `cd functions; npx tsc --noEmit` + `npm run build` (both tsconfigs) — clean
- Headless real-handler smoke (`node .devin/tmp/headless-306-check.mjs`) — **6 triggers × 3 probes, 18/18 PASS**. Invokes the actual compiled `onRequest` handlers.
- `api-audit-306-ops-guard.ts` pre-deploy run — correctly reported the *old* 403 contract on live prod (script verified working; detects the intended new contract)

## Scenarios

### S1 — Rejection paths on all 6 ops triggers (headless real handlers)
- **Confirms:** AC1 (shared guard at every site — reject path IS the shared helper), AC3 (401 contract)
- **Steps:** `node .devin/tmp/headless-306-check.mjs` — per endpoint: POST missing `x-admin-secret`; POST wrong secret
- **Expected:** 401 `{ok:false,error:'Unauthorized'}` + `WWW-Authenticate: x-admin-secret`
- **Result:** ☒ PASS — 12/12 green on real handler code

### S2 — Guard-pass-through on all 6 (headless real handlers)
- **Confirms:** AC1/AC2 — the env-bound secret resolves via `defineSecret().value()` and admits a matching header; the guard sits BEFORE downstream work
- **Steps:** POST with the correct secret + a request that short-circuits downstream (validation 400 for pilot/ts-build/delta-pick; dead-port Firestore → 500/timeout for full-backfill/coverage/swing-set — the post-guard `[fn] start` logs prove admission)
- **Expected:** any non-401 downstream status (a 401 would respond before the guard)
- **Result:** ☒ PASS — 6/6: delta-pick 400 `Missing required symbol`, ts-build 400 `Missing required symbol`, pilot 400 `Cannot execute a dry run`, full-backfill 500 `Failed to determine service account` (enqueue reached), coverage + swing-set entered post-guard work (post-guard start logs; Firestore call unresolved at 30s cutoff)

### S3 — Unit suite + typecheck
- **Confirms:** spec coverage — `http-admin.test.ts` (7: helper contract incl. timing-safe compare, fail-closed on unconfigured secret) + `ops-trigger-guard.test.ts` (18: 6 triggers × missing/wrong→401 + correct→downstream)
- **Steps:** `npx jest`; `npx tsc --noEmit` + `npm run build`
- **Result:** ☒ PASS — 1594/1594, tsc clean on both configs

### S4 — Post-deploy contract detection (verify script sanity)
- **Confirms:** the deployed-contract verify script actually detects violations
- **Steps:** `npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-306-ops-guard.ts` against current (pre-#306) prod
- **Expected:** FAILs matching the old contract (403 / `Forbidden` envelope) — proves the script isn't vacuously green; optional positive probe SKIPped (env unset)
- **Result:** ☒ PASS — 24 expected FAILs on old 403 contract across all 6 triggers; `SKIP: HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET unset` confirmed the env-gate works

### S5 — Live positive path (post-deploy)
- **Confirms:** real secret → guard admits → real work (covered only where safe)
- **Steps:** post-deploy, run the verify script + optional `HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET` env-gated probe on the zero-write coverage endpoint per `api-audit-306.md`
- **Result:** ☐ SKIPPED — descoped to post-ship (a valid secret fires real backfill jobs on write triggers; only the read-only coverage probe is safe). The verify script (run post-ship) is the executable form of this check.

## Manual UI/UX refinement pass
- Not applicable — no user-facing surface (backend auth shell only).

## Findings
- **Environment defect (pre-existing, unrelated to this diff):** firebase emulator still broken repo-wide (firebase-tools 14.6.0 vs firebase-functions v7 — `functions.config() removed` kills workers). Same defect noted in #307 UAT; still recommend `/proj triage`.
- **Build defect (repo tooling, fixed in-session):** `tsc -p scripts/tsconfig.json` reported phantom duplicate-global errors on `api-audit-307-partner-migration.ts` — stale semantic diagnostics cached in `lib/tsconfig.tsbuildinfo` (main project's buildinfo, not the scripts one at `functions/.tsbuildinfo`). Deleting it resolved; `api-audit-306-ops-guard.ts` also got `export {};` so future global-scope collisions can't recur.
- No product defects found during scenario execution.

## Traceability
| Acceptance criterion | Scenario |
|---|---|
| AC1 all triggers via `requireAdminSecret`, private copies deleted | S1 (reject path is the shared helper on all 6), S2, plus zero-private-copy grep verified in review |
| AC2 `triggerFullBackfillJobs` on `defineSecret` | S2 (env-bound secret resolves; enqueue reached → 500 credentials, not 401) |
| AC3 wrong/missing → 401 everywhere | S1 (12/12), S4 (verify script asserts the 401 contract post-deploy) |
