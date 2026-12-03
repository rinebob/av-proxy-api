**Topic:** API Audit and Remediation  
**Topic Slug:** api-audit-fix  
**Thread:** Auth Surface Remediation  
**Thread Slug:** auth-surface-remediation  
**Issue:** #303  
**Thread Parent:** #291  
**Topic Parent:** #290  
**Task:** #306  
**Domain:** OPS  
**Type:** CODE-REVIEW  
**Status:** Approved  
**Created:** 2026-12-03  
**Last Updated:** 2026-12-03  

# Code Review — Task #306: Ops-surface convergence — requireAdminSecret + defineSecret

## Summary

Three axes ran in parallel (Standards, Spec, Thermo-nuclear) plus the full Jest suite. The change converges all six `x-admin-secret` ops triggers on the shared `requireAdminSecret` guard: `triggerFullBackfillJobs` moved from a `secrets:['NAME']` string mount + `process.env` read to `defineSecret` + the shared guard; `triggerHistoricalOptionsPilot`, `triggerHistoricalOptionsTimeSeriesBuild`, and `triggerDeltaPickMaterialize` had their private `isAdmin` copies deleted; `getHistoricalOptionsCorpusCoverage` and `backfillSwingSets` were already conformant. The guard's reject contract changed from `403 Forbidden` to **`401 Unauthorized` + `WWW-Authenticate: x-admin-secret`** (AC3/TEST J5), and the comparison is now length-gated + `crypto.timingSafeEqual`. The pilot's private `normalizeSymbols` and `isValidIsoDate` copies were also converged on the shared `http-admin`/`date-time.utils` helpers; `av-full-backfill`'s inline symbol normalizer likewise (which also gained dedup). New specs: `http-admin.test.ts` (helper contract) + `ops-trigger-guard.test.ts` (all 6 triggers invoked through their real `onRequest`+`withCors` shells — missing/wrong → 401, correct secret → downstream status). Post-deploy smoke `api-audit-306-ops-guard.ts` + guide added; stale 403 expectations repaired across 5 verify/runbook/UAT docs.

**No CRITICAL or MAJOR findings on any axis.** Ten MINOR/NIT findings fixed during review.

## Pass protocol

```text
First pass complete — Spec found 2 findings (symbols:'' semantic edge on the normalizeSymbolList swap; stale 403 in usage-guide) + NITs; Standards found 3 MINORs (stale 403 in RUNBOOK + UAT; private isValidIsoDate left in pilot; inline normalizer left in av-full-backfill) + NITs; Thermo-nuclear found 5 MINORs (same stale docs; smoke false-green hole — unbound secret bricks a trigger while reporting green; FieldValue missing from init mock) + NITs (timing-safe compare, WWW-Authenticate, IAM-403 diagnosis, surface-auth-audit staleness)
Second pass complete — every finding dispositioned: 10 fixed (all stale-403 docs ×4 surfaces, inline normalizers →normalizeSymbolList with blank-string semantics preserved + dedup gained, pilot isValidIsoDate→shared import, FieldValue mock + env cleanup, timingSafeEqual + WWW-Authenticate, optional real-secret positive probe on the zero-write coverage endpoint, IAM-403 as a 403-cause in the guide, surface-auth-audit ops rows corrected); re-verified 25/25 spec tests + full suite 1591/1591 + tsc clean
Convergence: PASS — CRITICAL/MAJOR = 0, all findings fixed or accepted-as-NIT, all 3 ACs satisfied
```

## Findings by severity

### Critical
None.

### Major
None.

### Minor — fixed in this review

| Finding | Axis | Fix |
|---|---|---|
| Stale 403 contract in `102-127-RUNBOOK-backfill-swing-sets.md`, `102-192-156-UAT…md` (3 places incl. an actionable checklist), `historical-options-backfill-usage-guide.md` troubleshooting section | Standards + Spec + Thermo | All updated to 401 (UAT lines annotated "403 before Task #306") |
| `av-full-backfill.http.ts` retained a hand-rolled symbols normalizer — missed convergence, and it lacked the dedup filter | Standards + Thermo | Replaced with `normalizeSymbolList`; dedup gained; blank-string→undefined semantics preserved with a comment |
| Pilot `symbols:''` semantic edge — `normalizeSymbolList('')` returns `[]` (early-return) where the deleted local returned `undefined` (defaults to options-enabled set) | Spec | Blank string now mapped to `undefined` before the call — pre-#306 semantics preserved in both pilot and av-full-backfill |
| Smoke false-green hole — a trigger deployed without its `secrets:` binding returns 401 to everything and the reject-only script reports green | Thermo | Optional positive probe: `HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET` env var → POST `{symbols:[]}` to the documented zero-write coverage endpoint, expects non-401; skipped with notice otherwise |
| `ops-trigger-guard.test.ts` `firebase-admin-init` mock lacked `FieldValue` — survived only by call-graph depth | Thermo | Added `FieldValue: {}` to the mock |
| `defineSecret`-mounted secrets shouldn't be compared with `!==` — shared guard is the single compare point | Thermo | `crypto.timingSafeEqual` on length-gated trimmed values |
| 401 emitted without `WWW-Authenticate` (RFC 7235) | Thermo | `WWW-Authenticate: x-admin-secret` on reject; asserted in the helper spec |
| `api-audit-306.md` attributed 403 solely to "old contract" — a Cloud Run IAM denial also produces a bare 403 | Thermo | Guide now lists IAM denial (missing `run.invoker`) as a 403 cause |
| `surface-auth-audit.md` ops rows + helper bullet described the pre-migration state in present tense | Thermo | Ops table rows now record `requireAdminSecret`/`defineSecret` + "Converged Task #306" |
| `ops-trigger-guard.test.ts` set six secret env vars in `beforeAll` with no restore | Standards + Spec + Thermo | `afterAll` cleanup added |

### Nits — accepted as-is

- 405-before-guard ordering (GET → 405, not 401) — unchanged behavior, correct HTTP semantics, leaks only "POST expected."
- `av-full-backfill` is the only trigger without `withCors` — pre-existing, recorded in the audit table; out of scope.
- `invoke = (fn: any)(req,res)` type-erasure in the spec — `HttpsFunction` isn't typed as an express handler; the assertion is on real downstream status, acceptable.

## AC traceability

| AC | Verdict |
|---|---|
| All ops triggers call `requireAdminSecret`; private guard copies deleted | **Met** — 6/6 route through the helper; three private `isAdmin` copies + one inline `process.env` check deleted; repo-wide grep confirms zero remaining private copies and zero `process.env.*SECRET` reads under `functions/src` |
| `triggerFullBackfillJobs` uses `defineSecret` like siblings | **Met** — `defineSecret` param + `secrets:[param]` mount, matching all five siblings |
| Wrong/missing secret → 401 on every ops trigger | **Met** — helper emits 401 + `WWW-Authenticate`; 6-site spec asserts it; live contract deferred to the post-deploy smoke per the verify convention |

## Test results

- `http-admin.test.ts` — 7 cases: pass-through, missing/wrong/empty/whitespace → 401 envelope + `WWW-Authenticate`, unconfigured secret fail-closed, trim equivalence.
- `ops-trigger-guard.test.ts` — 18 cases: all 6 triggers × {missing, wrong → 401 envelope} + correct-secret → downstream status (202/400/200) proving guard passage through the real `onRequest`+`withCors` shell; `defineSecret().value()` resolves via env, the same mechanism the Functions runtime uses.
- Full suite: **1591/1591 green** (130 suites), re-run after review fixes.
- `tsc --noEmit` clean.

## Verdict

**PASS.** Task #306 may advance to QA. No deferred items.

## UAT notes

- Deployed contract check: `npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-306-ops-guard.ts` post-deploy — 6 triggers × 4 assertions (missing/wrong → 401 `Unauthorized` envelope); optional `HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET` env var enables the zero-write positive probe.
- Manual positive path for non-coverage triggers per `api-audit-306.md` (a valid secret fires real work).
