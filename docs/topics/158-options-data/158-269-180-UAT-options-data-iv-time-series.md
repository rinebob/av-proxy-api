**Topic:** IV time series  
**Topic Slug:** iv-time-series  
**Thread:** IV history for all tracked symbols  
**Issue:** #269 (QA) / #180 (Task)  
**Task:** #180  
**Blueprint Parent:** #167  
**Thread Parent:** #159  
**Topic Parent:** #158  
**Domain:** OPTIONS-DATA  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-11-28  
**Last Updated:** 2026-11-28  

# UAT — Task #180: consumer IV metrics endpoint (getIvMetricsV2)

## Context

Task #180 was closed ~6 weeks ago without implementation — the endpoint
never existed in code or deploy. Reopened 2026-11-28 and implemented to
its original spec: consumer-facing sibling of `partnerIvMetricsV2` under
`onRequest` + `withCors` + Firebase `authenticateRequest`, sharing all
query logic via the extracted `iv-metrics-query.ts`.

## Executed scenarios

- [x] **Unit suite** — `get-iv-metrics.test.ts` 12/12 green:
  method 405, Firebase-reject early exit (zero reads), 400 matrix
  (missing/malformed, >10yr span, all-unknown metrics), 404 untracked,
  **signature check `optionsEnabled=false` → 200** (no gate), year-boundary
  ordering, metrics filter, default-all-fields, empty range, 500 path
- [x] **Refactor parity** — `iv-metrics-partner.test.ts` 10/10 green,
  proving the shared-module extraction is behavior-identical on the
  partner surface (same statuses, messages, codes)
- [x] **Regression** — full suite **110 / 1,306 green**; `tsc --noEmit`
  clean on src and scripts tsconfigs
- [x] **Review gate** — `158-167-180-CODE-REVIEW-…md` — PASS (self-review;
  layering inversion found + fixed via `common/request.utils.ts` move)
- [x] **Deploy probe** — `getivmetricsv2-….run.app` → 404 (correctly not
  deployed yet; the sibling control endpoint returns 401)

## Deferred — post-deploy obligation

The production smoke cannot run until the function deploys (it deploys
with the next prod commit). After deploy:

```powershell
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json `
  functions/scripts/verify/options-data-180-consumer-iv-metrics.ts QQQ
```

Covers: unauth→401, POST→405, OPTIONS CORS; with
`GET_IV_METRICS_ID_TOKEN` (any Firebase ID token for the project):
range/point reads echoing stored values, metrics filter, 400/404, and
`optionsEnabled=false` → 200.

## Verdict

**PASS** — all executable checks green; live smoke documented and queued
as the post-deploy acceptance step. Ship approval remains with the user
(commit + deploy are separate gates).

## Related

- `functions/src/v2/common/functions/get-iv-metrics.ts` — implementation
- `functions/src/v2/symbol-metrics/services/iv-metrics-query.ts` — shared seam
- `functions/scripts/verify/options-data-180-consumer-iv-metrics.{ts,md}` — smoke
