**Topic:** Interpolated Option OHLC Bars  
**Topic Slug:** interpolated-option-ohlc-bars  
**Issue:** #301  
**Topic Parent:** #3  
**Task:** #282  
**Domain:** HISTORICAL-OPTIONS  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-11-30  
**Last Updated:** 2026-11-30  

# UAT — As-traded series reconstructor (#282)

## Scope

`shared/options/as-traded-price.utils.ts` — `buildAsTradedSeries` reconstructs
as-traded underlying prices (same scale as option strikes/marks) from
split-adjusted `sa-time-series` bars: `asTraded = adjusted × cumulative sc`
for splits strictly after the bar's date. Feeds the OHLC interpolator (#283).

Task acceptance criteria:
1. `buildAsTradedSeries` exported via `@shared/options`; returns `Map<date, {o,h,l,c}>`
2. Multiply convention: `asTraded = adjusted × cumulative sc` (pinned vs prod)
3. Split bar's own `sc` excluded; multi-split cumulative bands correct
4. No-splits identity; malformed `sc` (0/negative/NaN) treated as 1

## Prerequisites

- Repo checkout, `functions/` deps installed, `npm run copy-shared` after `shared/` edits
- For S3 (prod pin): `GCLOUD_PROJECT=alpha-vantage-proxy-api` + ADC (`gcloud auth application-default login`)

## Getting to the feature

No UI. Unit seam via jest; prod seam via the verify script:

```bash
cd functions
npx jest tests/shared/options/as-traded-price.utils.test.ts
GCLOUD_PROJECT=alpha-vantage-proxy-api npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/historical-options-282-as-traded.ts
```

## Automated evidence (executed this session)

- `npx jest tests/shared/options/as-traded-price.utils.test.ts` — 6/6 green
- `npx jest` (full suite) — 114 suites / 1373 tests green
- `npx tsc --noEmit` — clean
- `historical-options-282-as-traded.ts` — 5/5 PASS against real prod TQQQ 2022 shard

## Scenarios

### S1 — Multiply convention on a single split
- **Confirms:** AC 1, 2
- **Steps:** jest case "prod TQQQ 2:1 pin" — bars [01-12 c=38.17, 01-13 c=35.4 sc=2, 01-14 c=35.935]
- **Expected:** 01-12 → 76.34 (×2); 01-13 → 35.4 unchanged; 01-14 → 35.935 unchanged
- **Result:** ☑ PASS (2026-11-30)

### S2 — Multi-split cumulative bands
- **Confirms:** AC 3
- **Steps:** jest case "cumulative product" — splits sc=2 (01-15) + sc=0.5 (01-20); check each band
- **Expected:** pre-first → ×1 (2×0.5); between → ×0.5; post → ×1; split bars exclude own sc
- **Result:** ☑ PASS (2026-11-30)

### S3 — Prod shard pin
- **Confirms:** AC 2 against real data (not fixture)
- **Steps:** run the verify script (above) — reads prod `symbol-data/TQQQ/.../years/2022`
- **Expected:** 251 bars; `sc=2` on 2022-01-13; 01-12 reconstructs ~76.34; split-day/post-split unchanged
- **Result:** ☑ PASS — 5/5 checks (2026-11-30)

### S4 — Degenerate inputs
- **Confirms:** AC 4
- **Steps:** jest cases — all-sc-1/absent identity; `sc ∈ {0, -2, NaN}` → treated as 1; unsorted input order
- **Expected:** identity output; malformed sc never zeroes/corrupts the series
- **Result:** ☑ PASS (2026-11-30)

## Manual UI/UX refinement pass

- Not applicable — SHARED task, no user-facing surface.

## Findings

None. One minor review finding was fixed in place during `/proj review`
(`sc<=0`/`NaN` guard + test) — confirmed by S4.

## Traceability

| Acceptance criterion | Scenario |
|---|---|
| Barrel export, `Map<date,{o,h,l,c}>` | S1 |
| Multiply convention (prod-pinned) | S1, S3 |
| Split-bar exclusion + multi-split bands | S1, S2 |
| Identity + malformed-sc handling | S4 |

## Regression / smoke

- [x] Full jest suite green — no regressions
- [x] `tsc --noEmit` clean
- [x] Barrel addition append-only

## Verdict

**PASS** — all scenarios green, including the real-prod pin.

## Results log

- 2026-11-30 — S1–S4 PASS; jest 6/6; full suite 1373/1373; prod shard verify 5/5
