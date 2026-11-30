**Topic:** Interpolated Option OHLC Bars  
**Topic Slug:** interpolated-option-ohlc-bars  
**Issue:** #279  
**Topic Parent:** #3  
**Task:** #281  
**Domain:** HISTORICAL-OPTIONS  
**Type:** Code Review  
**Status:** Complete  
**Created:** 2026-11-29  
**Last Updated:** 2026-11-29  

# Code Review — Task #281: BSM-Merton pricing util

## Verdict: PASS

## Scope

- `shared/options/black-scholes.utils.ts` (new, 83 lines)
- `shared/options/index.ts` (+1 barrel export)
- `functions/tests/shared/options/black-scholes.utils.test.ts` (new, 84 lines)
- `functions/scripts/verify/historical-options-281-bsm-pricing.ts` + `.md` (new)
- `functions/scripts/verify/README.md` (index row + Topic #3 execution-order section)
- `functions/scripts/verify/run-all.ts` (+1 entry)

## Standards axis

No findings. Single-purpose pure-function module matching `shared/options/`
conventions (JSDoc header, exported pure fns, typed `BsmInputs` interface,
`'call' | 'put'` union). No existing CDF util — no duplication. Barrel export
follows append convention. Test file matches existing test style (header doc
comment, describe/it, `@shared` import). No SDK calls — the compiled-artifact
contract is covered by the verification script instead. Verify docs/entries
match the scripts/verify conventions.

## Spec axis

All acceptance criteria met, none deferred:

- `blackScholesMerton` + `normalCdf` exported from `shared/options` — ✓
- Correct BSM values vs independently computed fixtures (call 10.45, put 5.57) — ✓
- Intrinsic fallback at `T<=0` (call and put, negative T) — ✓
- Non-negative clamp on edge inputs (deep OTM, S=0, K=0) — ✓
- Unit tests at the pure-function seam — ✓
- Dividend-yield direction (Merton q) — ✓ (beyond-baseline coverage)
- Put-call parity — ✓ (beyond-baseline coverage)

## Thermo-nuclear axis

Two nits, no critical/major/minor findings:

- **Nit** — `sigma <= 0` falls back to *undiscounted* intrinsic `max(S−K,0)`;
  the true σ→0 limit is `max(S·e^{−qT} − K·e^{−rT},0)`. Practically unreachable
  (real IV > 0; the handler skips observations with absent IV in task #283/#286)
  and OHLC output is a display approximation. Acceptable as-is.
- **Nit** — `normalCdf(-10)` returns ~7.8e-24 rather than exactly 0 (A&S 26.2.17
  approximation asymmetry); result is clamped to [0,1]. Harmless for pricing.

Test quality: behavioral assertions with independent expected values
(textbook/parity literals), no type erasure, no no-assert tests, no timing
dependencies. Degenerate-input guards (`S<=0`, `K<=0`) return the correct
limiting values.

## Test results

- Task tests: 7/7 pass (`black-scholes.utils.test.ts`)
- Full suite: **112/112 suites, 1353/1353 tests — all pass**
- `tsc --noEmit`: clean
- Verification script `historical-options-281-bsm-pricing.ts` (compiled
  `@shared` barrel): all 6 checks PASS

## Pass sequence

- First pass complete — Standards: no findings; Spec: all criteria met; Thermo-nuclear: 2 nits (σ=0 undiscounted-intrinsic fallback; normalCdf tail asymmetry)
- Second pass complete — union coverage check across all 7 changed files, every error path re-examined, no new findings
- Convergence: PASS — no critical or major findings; nits documented, not blocking
