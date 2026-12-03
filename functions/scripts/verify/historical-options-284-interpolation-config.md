# Verify: #284 — Interpolation config + API type fields (BE)

**Script:** `historical-options-284-interpolation-config.ts`
**Run from:** `functions/`
**Environment:** none — computed checks against the real modules. No Firestore, GCS, or external APIs; read-only; registered in `run-all.ts`.

```bash
cd functions
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/historical-options-284-interpolation-config.ts
```

## What it checks (12 assertions)

| Group | Checks |
|---|---|
| Pinned constants | `riskFreeRate=0.04`, `dividendYields={QQQ:0.005, TQQQ:0}`, `defaultDividendYield=0`, `roundingDecimals=2`, `markDivergenceWarnRatio=0.10`, `underlyingRetryAttempts=1` |
| `resolveDividendYield` | QQQ/TQQQ mapped → configured yield + `mapped:true`; unmapped symbol → default + `mapped:false` (handler decides whether to warn) |
| Type seam | `open`/`high`/`low` strings attach to `TimeSeriesApiObservation`; `toApiObservation` never populates them (post-mapping attach only) |

## Passing result

```
12 passed, 0 failed
=== All verification checks passed ===
```

## Notes

- The interpolated fields are **response-only** — they are not storage fields and not aliases; `toApiObservation` is untouched by design (fields attach post-mapping during the interpolator pass in #286).
- `mapped` flag exists so the handler can warn once per request on unmapped symbols rather than per observation.
