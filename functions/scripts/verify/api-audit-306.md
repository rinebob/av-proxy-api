# Task #306 — Ops-surface secret-guard verification

Post-deploy smoke for the `x-admin-secret` ops surface. All six triggers must
route through the shared `requireAdminSecret` guard + `defineSecret`, so a
missing or wrong secret rejects uniformly.

## Script

`api-audit-306-ops-guard.ts`

## What it verifies

For each of the six ops triggers:

- Missing `x-admin-secret` → `401` + `{ok:false,error:'Unauthorized'}`
- Wrong `x-admin-secret` → `401` + `{ok:false,error:'Unauthorized'}`

Triggers covered:

- `triggerFullBackfillJobs`
- `triggerHistoricalOptionsPilot`
- `triggerHistoricalOptionsTimeSeriesBuild`
- `triggerDeltaPickMaterialize`
- `getHistoricalOptionsCorpusCoverage`
- `backfillSwingSets`

Every request is rejected inside the guard — no trigger body runs, so the
script is read-only against prod.

## Usage

```powershell
cd functions
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-306-ops-guard.ts
```

No arguments are required. Run it only **after** deploy — the 401 contract
exists only once this change is live.

**Optional positive probe:** if `HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET` is
set in your environment, the script sends it to
`getHistoricalOptionsCorpusCoverage` with `{"symbols":[]}` (documented
zero-write) and expects a non-401 response. This catches a trigger deployed
without its `secrets:` binding — every request would be 401 and the
reject-only checks would still report green. Other triggers are never sent a
valid secret (it would fire real work).

## Passing result

`PASS` lines for each check (6 triggers × 4 assertions = 24), ending
`ALL CHECKS PASSED`, exit code 0.

## Failing result

- `403` on missing/wrong secret → old contract still deployed (redeploy), or
  a platform-level IAM denial (the caller lacks `run.invoker` — Cloud Run
  rejects before the function runs, with no app envelope).
- `200/202/400/405` without a secret → the guard is not wired; check the
  handler for a private copy or a missing `requireAdminSecret` call.
- Non-`Unauthorized` body → the guard is not the shared helper.
- DNS/connection failure → the function is not deployed or the route changed.

## Positive path (manual)

For triggers other than `getHistoricalOptionsCorpusCoverage`, verify the
positive path manually with the real secret and that trigger's safe flags —
e.g. `backfillSwingSets` with `{"dryRun":true}` — and expect a non-401
response. A correct `x-admin-secret` lets the real trigger run (task
enqueues, corpus builds, sweeps), so the script never sends it to them.
