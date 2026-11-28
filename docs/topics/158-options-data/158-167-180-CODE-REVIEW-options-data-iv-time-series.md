**Topic:** IV time series  
**Topic Slug:** iv-time-series  
**Thread:** IV history for all tracked symbols  
**Thread Slug:** iv-history  
**Issue:** #180  
**Task:** #180  
**Blueprint Parent:** #167  
**Thread Parent:** #159  
**Topic Parent:** #158  
**Domain:** OPTIONS-DATA  
**Type:** Code Review  
**Status:** Complete  
**Created:** 2026-11-28  
**Last Updated:** 2026-11-28  

# Code Review — Task #180: consumer IV metrics endpoint (getIvMetricsV2)

**Reviewer note:** this is a self-review by the implementing session —
the task sat closed-but-unimplemented for ~6 weeks and was reopened and
built under the docs-backfill directive. Findings below are a genuine
critique of the final diff, not a third-party gate; a human pass remains
worthwhile given that history.

## Scope reviewed

- `functions/src/v2/common/functions/get-iv-metrics.ts` (new — handler + `getIvMetricsV2`)
- `functions/src/v2/symbol-metrics/services/iv-metrics-query.ts` (new — shared query logic)
- `functions/src/v2/partner/iv-metrics-partner.ts` (refactor — parse/rows/error replaced by shared calls)
- `functions/src/v2/common/request.utils.ts` (new — relocated generic parsers + `SYMBOL_PATTERN`)
- `functions/src/v2/partner/partner-request.utils.ts` (deleted — moved whole)
- `functions/src/v2/partner/historical-options-request.utils.ts` (`SYMBOL_PATTERN` now imported)
- 5 repointed importers + 1 repointed test
- `functions/src/index.ts` — export
- `functions/tests/v2/common/get-iv-metrics.test.ts` (12 tests)
- `functions/scripts/verify/options-data-180-consumer-iv-metrics.{ts,md}` + README row

## Findings (remediated in-review)

1. **Inverted module dependency (minor → fixed)** — first draft of
   `iv-metrics-query.ts` (symbol-metrics domain layer) imported generic
   request parsers and `SYMBOL_PATTERN` from `partner/` (surface layer):
   domain → surface. Fixed properly by relocating the pure parsers
   (`toFirstString`, `parseOptionalDate`, `parseOptionalNumber`,
   `parseOptionalNonNegativeNumber`, `parseOptionalBool`,
   `parseOptionalDateList`, `parseOptionType`) and `SYMBOL_PATTERN` to the
   new neutral `common/request.utils.ts`; `partner-request.utils.ts`
   deleted, 6 importers repointed, `historical-options-request.utils.ts`
   imports `SYMBOL_PATTERN` for its own use. Layer order is now
   `common` ← `symbol-metrics` ← `partner`/`common` surfaces. Verified
   by typecheck + 272 affected tests.
2. **Dead local helpers in partner handler (nit → fixed)** — after the
   extraction, local `sendPartnerError`/`parseMetricsParam`/`MAX_*`
   consts were removed; `sendPartnerError` retained only as an alias to
   `sendIvMetricsError` so the call sites and error envelope are byte-
   identical.
3. **Guessed run.app default URL in verify script (accepted)** —
   `getivmetricsv2-lsluydmucq-uc.a.run.app` follows the observed sibling
   pattern but is unverified until deploy; `GET_IV_METRICS_ENDPOINT`
   overrides it.

## Verified against the task AC

- Firebase-authed GET returns ascending `IvMetricsRow[]` across year
  boundaries; empty range → `[]` (tests 8, 11)
- `metrics=` whitelist-filters, default all; 404 untracked; unauth →
  Firebase middleware 401, handler performs no reads (tests 2, 3, 5, 9)
- Shared row-assembly + whitelist reused by `partnerIvMetricsV2` — the
  partner handler's 10 existing tests pass unchanged (behavior-identical
  refactor; error statuses/messages/codes preserved per `parseIvMetricsQuery`
  reason mapping)
- **No OPTIONS_NOT_ENABLED gate** on the consumer surface — pinned by the
  signature test (`optionsEnabled=false` → 200 with rows)
- Handler-seam unit tests; `index.ts` export; verify-script smoke

## Test results

- `get-iv-metrics.test.ts` — 12/12 green (method, auth-early-exit,
  400 matrix ×3 incl. span + all-unknown metrics, 404, no-gate signature,
  year-boundary ordering, filter, default-all, empty, 500)
- `iv-metrics-partner.test.ts` — 10/10 green (no regression)
- Full suite — **110 suites / 1,306 tests green**; `tsc --noEmit` clean on
  both src and scripts tsconfigs

## Residuals (accepted)

- **Live verify deferred to post-deploy** — the function isn't deployed
  yet; the smoke script covers unauth/405/CORS without a token and the
  full read path with `GET_IV_METRICS_ID_TOKEN`. Run it after the next
  function deploy; `optionsEnabled=false → 200` needs one disabled
  tracked symbol to exist (script SKIPs cleanly otherwise).
- `res.statusCode` logged on the auth-reject path reflects whatever the
  Firebase middleware last set — matches sibling convention.
- Consumer error envelope reuses the partner `{ok,error,code,timestamp}`
  shape rather than the terser `{error}` of older `get*V2` endpoints —
  deliberate, one envelope across the IV pair.
