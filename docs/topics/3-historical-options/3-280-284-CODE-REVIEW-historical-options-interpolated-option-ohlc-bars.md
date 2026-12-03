**Topic:** Interpolated Option OHLC Bars
**Topic Slug:** interpolated-option-ohlc-bars
**Blueprint:** #280 (BE)
**Task:** #284 — Interpolation config + API type fields
**Domain:** HISTORICAL-OPTIONS
**Type:** Code Review
**Verdict:** PASS
**Created:** 2026-12-02

# Code Review: #284 — Interpolation config + API type fields

## Scope (6 files)

- `functions/src/v2/historical-options-corpus/services/ohlc-interpolation.config.ts` (new, 53 lines)
- `functions/src/v2/historical-options-corpus/services/time-series-contract.utils.ts` (+5: optional `open`/`high`/`low`)
- `functions/tests/v2/historical-options-corpus/ohlc-interpolation.config.test.ts` (new, 6 tests)
- `functions/scripts/verify/historical-options-284-interpolation-config.{ts,md}` (new)
- `functions/scripts/verify/run-all.ts` + `README.md` (registration)

## Axis 1 — Standards

Config module in the established `services/` location with JSDoc on every
export; named constants match the IMPL doc verbatim. `resolveDividendYield`
returns `{dividendYield, mapped}` — the minimal surface for the handler's
once-per-request warn (warn itself belongs to #286's handler seam, correctly
not built here). Interface change is strictly additive with a why-comment.
Tests at the config + type seams; verify script is read-only computed
checks, run-all registered.

**Findings: none.**

## Axis 2 — Spec

| AC | Status |
|---|---|
| `riskFreeRate: 0.04` | ✅ pinned + tested |
| `dividendYields: {QQQ:0.005, TQQQ:0}` + `defaultDividendYield: 0` | ✅ |
| `roundingDecimals: 2` | ✅ |
| `markDivergenceWarnRatio` (~0.10) | ✅ 0.1 |
| `underlyingRetryAttempts: 1` | ✅ |
| `TimeSeriesApiObservation` optional `open`/`high`/`low`; mappings untouched | ✅ `toApiObservation` proven not to populate |
| Unit tests pass | ✅ 6/6 |
| TEST: mapped → configured q; unmapped → default (warn at handler seam) | ✅ via `mapped` flag |

**Findings: none.**

## Axis 3 — Thermo-nuclear

- `hasOwnProperty.call` for map membership — correct; a proto-member key
  like `'toString'` resolves to the default rather than a function value.
- Config exports are `const` bindings; `dividendYields` record is
  technically mutable — consistent with codebase config style, non-issue.

**Minor (non-blocking):**

- `resolveDividendYield` does not normalize case — relies on upstream
  symbol uppercasing (safe: all tracked/requested symbols are normalized
  on ingestion; flagged for awareness only).
- Foreign one-word comment change ("Consumer-facing"→"Partner-facing")
  shares the same util file — belongs to another session's rename; will be
  excluded from this task's ship hunks.

## Test results

- Task suite: 6/6 · Full suite: **1483/1483 across 122 suites** · `tsc --noEmit` clean · Verify script **12/12**

## Pass sequence

```text
First pass complete — Standards: no findings; Spec: all criteria met; Thermo-nuclear: 2 minors (case-normalization nit; foreign comment line sharing the file)
Second pass complete — union coverage over all 6 files, every export path re-examined, full suite green; no further findings
Convergence: PASS — no critical/major findings
```

## Verdict: **PASS**
