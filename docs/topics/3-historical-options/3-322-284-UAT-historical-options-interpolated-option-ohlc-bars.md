**Topic:** Interpolated Option OHLC Bars
**Topic Slug:** interpolated-option-ohlc-bars
**Issue:** #322 (QA)
**Task:** #284 — BE interpolation config + API type fields
**Topic Parent:** #3
**Type:** UAT
**Status:** Complete
**Created:** 2026-12-02
**Last Updated:** 2026-12-02

# UAT: #284 — Interpolation config + API type fields

## Scope

Foundational prefactor for BE blueprint #280: `ohlc-interpolation.config.ts`
(risk-free rate, per-symbol dividend-yield map, default yield, rounding
decimals, mark-divergence warn ratio, underlying-retry count) plus optional
`open`/`high`/`low` string fields on `TimeSeriesApiObservation`. No runtime
consumer exists yet — this task delivers the config seam and the type seam
that #285/#286 wire into the handler.

## Prerequisites

- Repo checkout at `av-proxy-api`, Node + dev deps installed (`cd functions && npm ci` if needed)
- `shared/` compiled: `npm run build:shared` (repo root) after any `shared/` edits
- No credentials, emulator, or running services required — all checks are
  local unit tests, a committed verify script, and the typecheck

## Getting to the feature

The feature is a code seam, not a UI route. All verification is
command-line from `functions/`:

```bash
cd functions
npx jest tests/v2/historical-options-corpus/ohlc-interpolation.config.test.ts
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json \
  scripts/verify/historical-options-284-interpolation-config.ts
npx tsc --noEmit
```

## Automated evidence

- `functions/tests/v2/historical-options-corpus/ohlc-interpolation.config.test.ts` — 6 tests
- `functions/scripts/verify/historical-options-284-interpolation-config.ts` — 12 computed checks (in `run-all.ts`)
- `npx tsc --noEmit` — whole-project typecheck

## Scenarios

### S1 — Pinned constants exported with exact values

- **Confirms:** all six config exports match the IMPL doc pins.
- **Steps:** run the verify script (command above).
- **Expected:** checks 1–7 PASS — `riskFreeRate=0.04`,
  `defaultDividendYield=0`, `roundingDecimals=2`,
  `markDivergenceWarnRatio=0.10`, `underlyingRetryAttempts=1`,
  `dividendYields.QQQ=0.005`, `dividendYields.TQQQ=0`.
- **Result:** PASS — verify output shows all 7 with expected values.

### S2 — `resolveDividendYield` mapped/unmapped resolution

- **Confirms:** mapped symbol returns its configured `q` with
  `mapped:true`; unmapped returns `defaultDividendYield` with
  `mapped:false` (the flag the #286 handler warns on once per request).
- **Steps:** verify script checks 8–10.
- **Expected:** `QQQ → {0.005, mapped:true}`; `TQQQ → {0, mapped:true}`
  (explicit 0 is mapped, not default); `NFLX → {0, mapped:false}`.
- **Result:** PASS.

### S3 — `TimeSeriesApiObservation` accepts optional `open`/`high`/`low`

- **Confirms:** the type seam — interpolated candle fields can be attached
  post-mapping as strings; existing mappings untouched.
- **Steps:** verify script checks 11–12 + unit test
  `toApiObservation does not fabricate interpolated fields`.
- **Expected:** a literal `TimeSeriesApiObservation` with
  `open`/`high`/`low` strings type-checks; `toApiObservation` output has
  the three fields absent.
- **Result:** PASS.

### S4 — Negative: proto-member / odd symbol keys

- **Confirms:** map-membership uses own-property check — a symbol like
  `toString` (or any prototype key) resolves to the default yield, not a
  function value.
- **Steps:** covered by `resolveDividendYield` fallback tests
  (unmapped → `{0, mapped:false}`) — `hasOwnProperty.call` verified in
  code review axis 3.
- **Result:** PASS.

### S5 — Typecheck regression

- **Confirms:** additive interface change breaks no existing consumer.
- **Steps:** `cd functions && npx tsc --noEmit`.
- **Expected:** zero diagnostics.
- **Result:** PASS — exit 0, no output.

## Manual UI/UX refinement pass

Not applicable — no user-facing surface (config constants + interface
fields only; the partner response fields land in #286).

## Findings

None. (Code review noted two non-blocking minors — no symbol-case
normalization in the resolver, and a foreign one-word comment change
sharing the util file. Neither affects acceptance.)

## Traceability

| Criterion | Scenario |
|---|---|
| Config exports `riskFreeRate: 0.04`, `dividendYields {QQQ:0.005,TQQQ:0}`, `defaultDividendYield: 0`, `roundingDecimals: 2`, `markDivergenceWarnRatio`, `underlyingRetryAttempts: 1` | S1 |
| `TimeSeriesApiObservation` accepts optional `open?`/`high?`/`low?` strings | S3 |
| Existing mappings untouched (`toApiObservation` doesn't populate) | S3 |
| Unit tests pass | S1–S3 (6/6) |
| TEST doc: mapped symbol → configured `q` | S2 |
| TEST doc: unmapped → `defaultDividendYield` + warn signal available | S2 (`mapped` flag; warn itself is #286) |
| TEST doc: warn-at-handler-seam seam preserved | S4 + review |

## Regression / smoke

- [x] `npx tsc --noEmit` — clean (S5)
- [x] Full jest suite 1483/1483 (122 suites) — run at review, file set unchanged since
- [x] Verify script registered in `run-all.ts` and `README.md` index

## Verdict

**PASS** — all scenarios pass; no findings; no user-facing surface.

## Results log

| Scenario | Result | Evidence |
|---|---|---|
| S1 constants | PASS | verify script 7/7 value checks |
| S2 resolver | PASS | `QQQ→{0.005,mapped}`, `TQQQ→{0,mapped}`, `NFLX→{0,!mapped}` |
| S3 type seam | PASS | verify 11–12 + 2 unit tests |
| S4 proto-member | PASS | fallback returns `{0, mapped:false}` |
| S5 typecheck | PASS | `tsc --noEmit` exit 0 |
