**Topic:** Interpolated Option OHLC Bars  
**Topic Slug:** interpolated-option-ohlc-bars  
**Issue:** #289  
**Topic Parent:** #3  
**Task:** #281  
**Domain:** HISTORICAL-OPTIONS  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-11-29  
**Last Updated:** 2026-11-29  

# UAT — BSM-Merton pricing util (#281)

## Scope

`shared/options/black-scholes.utils.ts` — the Black-Scholes-Merton pricing
math that later tasks use to compute interpolated `open`/`high`/`low` on
option-contract time series at request time (Topic #3, SHARED blueprint #279).

Task acceptance criteria:
1. `blackScholesMerton` and `normalCdf` exported from `shared/options`
2. Correct BSM values against independently computed fixtures (textbook call 10.45 / put 5.57)
3. Intrinsic value when `timeToExpiryYears <= 0`
4. Result always finite and `>= 0` (clamp on degenerate inputs)
5. Unit tests covering normal cases and edge inputs

## Prerequisites

- Repo checkout at `av-proxy-api`, `functions/` dependencies installed
- `cd functions && npm run copy-shared` run after any `shared/` edit (compiles `shared/` into `functions/lib/shared/` so `@shared/*` resolves)
- No credentials, prod data, or external services needed — the feature is pure computation

## Getting to the feature

No UI. Exercise the compiled artifact directly:

```bash
cd functions
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/historical-options-281-bsm-pricing.ts
```

## Automated evidence (executed this session)

- `npx jest tests/shared/options/black-scholes.utils.test.ts` — 7/7 green
- `npx jest` (full suite) — 112 suites / 1353 tests green
- `npx tsc --noEmit` — clean
- `npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/historical-options-281-bsm-pricing.ts` — 6/6 checks PASS

## Scenarios

### S1 — Textbook ATM pricing via the compiled barrel
- **Confirms:** AC 1, 2
- **Steps:** run the verify script above; inspect the printed `call`/`put` values
- **Expected:** `call` ≈ 10.4506, `put` ≈ 5.5735 (S=K=100, T=1, r=0.05, σ=0.2, q=0)
- **Result:** ☑ PASS — `call=10.450575619322287`, `put=5.5735180693936925` (2026-11-29)

### S2 — Dividend yield (Merton extension)
- **Confirms:** AC 2 — q term applied correctly
- **Steps:** same run; check `q=0.03` line
- **Expected:** dividend-adjusted call < plain call (≈ 8.65)
- **Result:** ☑ PASS — `q=0.03 call=8.652526401581632` (2026-11-29)

### S3 — Intrinsic fallback at expiry
- **Confirms:** AC 3
- **Steps:** same run; check `T=0` line (S=110, K=100 call)
- **Expected:** exactly 10 (intrinsic `max(S−K,0)`)
- **Result:** ☑ PASS — `intrinsic=10` (2026-11-29)

### S4 — Degenerate inputs stay finite and non-negative
- **Confirms:** AC 4
- **Steps:** same run; check deep-OTM line (S=50, K=150, T=0.1, σ=0.3 call)
- **Expected:** finite `>= 0` (tiny positive BSM value, clamped)
- **Result:** ☑ PASS — `price=3.2153346333588905e-31` (2026-11-29)

### S5 — normalCdf sanity
- **Confirms:** AC 1, 5
- **Steps:** same run; check `normalCdf(0)` line
- **Expected:** ≈ 0.5 within approximation tolerance (< 1e-7)
- **Result:** ☑ PASS — `N(0)=0.5000000005248086` (2026-11-29)

## Manual UI/UX refinement pass

- Not applicable — SHARED task, no user-facing surface.

## Findings

None. Two review nits carried from the code review (documented, non-blocking):
σ≤0 falls back to undiscounted intrinsic rather than the `S·e^{−qT} − K·e^{−rT}`
limit (unreachable in practice — IV > 0 on real data); `normalCdf(-10)` returns
~7.8e-24 instead of 0 (clamped, harmless).

## Traceability

| Acceptance criterion | Scenario |
|---|---|
| Exports via `shared/options` barrel | S1 |
| Correct BSM values (textbook fixtures) | S1, S2 |
| Intrinsic at `T<=0` | S3 |
| Finite, non-negative results | S4 |
| Unit tests for normal + edge inputs | S1–S5 + jest evidence |

## Regression / smoke

- [x] Full jest suite green — no regressions in neighboring shared/options or functions code
- [x] `tsc --noEmit` clean
- [x] Barrel addition is append-only; no existing exports altered

## Verdict

**PASS** — all scenarios green on first execution.

## Results log

- 2026-11-29 — S1–S5 executed via `historical-options-281-bsm-pricing.ts` against the compiled `@shared/options` barrel: all PASS. Jest 7/7; full suite 1353/1353.
