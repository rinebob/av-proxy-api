# partner-297-add-tracked-endpoint.ts

Verifies Task #297 — `partnerAddTrackedSymbolV2` endpoint (Thread #275, Topic #274).

## What it covers

- Request validation: missing/illegal symbol → `400 INVALID_SYMBOL`; `source` >128 → `400 INVALID_SOURCE`
- Doc-state matrix on the real compiled core (stubbed doc handle):
  - no doc → `create()` minimal doc → `202 ACCEPTED` (symbol uppercased; `_isActive`, `_createdAt`, `_lastUpdated`, `optionsEnabled:false`, `optionsEnabledHistory:[]`, `_source` when supplied; **no AV fields**)
  - active `ready` / `price_data_ready` / no-status doc → `200 ALREADY_TRACKED` (no writes)
  - inactive doc → `merge {_isActive:true, _lastUpdated}` → `200 REACTIVATED`
  - `pending` / `onboarding_failed` → delete + create → `202 ACCEPTED` (ordering pin: failed+inactive must NOT reactivate)
  - `create()` `ALREADY_EXISTS` (code 6) → `202 ACCEPTED` (race loser)
- Shell wiring (static): exported from `index.ts`; **no `ALPHAVANTAGE_API_KEY`** in function options; **SA-only** `authenticateServiceAccount` (no `withCors` — server-to-server, no browser preflight) + partner SA/audience secrets; non-POST incl. OPTIONS → 405

## Run

```bash
cd functions
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/partner-297-add-tracked-endpoint.ts
```

Read-only — no credentials or deployed environment needed. Expected: `18 passed, 0 failed`.

Note: the deployed-endpoint smoke (real OIDC, Eventarc delivery, doc+publish observed) is the Phase-5 mutating script `partner-277-add-endpoint.ts` under task #300.
