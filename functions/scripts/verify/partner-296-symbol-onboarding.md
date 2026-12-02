# Task #296 — Symbol-onboarding service + bulkImport strict-match swap

## Script

`partner-296-symbol-onboarding.ts` — **read-only**, in `run-all.ts`. No prod writes, no AV calls (the `search` dep is stubbed — the seam under test is resolution logic, not the AV round-trip).

### What it verifies

- `SUPPORTED_SYMBOL_TYPES` is exactly `['Equity','ETF']`
- `strictMatchCandidates` replicates bulkImport's rule: exact symbol (case-insensitive both sides) + `matchScore === 1.0` with string coercion; missing symbol/score rejects
- `preferUSRegion` filters to `United States`; returns the input unmodified when filtering would empty the set
- `resolveSymbolOnboarding` full matrix: SYMBOL_NOT_FOUND / avFields mapping / ETF accept / UNSUPPORTED_TYPE (+ observed type in `detail`) / AMBIGUOUS_MATCH / US tiebreak
- bulkImport wiring: imports + calls `strictMatchCandidates`, inline `matchScore === 1.0` filter gone, and does NOT apply `preferUSRegion` (queue-for-review semantics preserved)

### Run

```bash
cd functions
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/partner-296-symbol-onboarding.ts
```

### Pass

17 `PASS:` lines ending with `=== All verification checks passed ===`.

### Fail

`FAIL: {check}` and exit 1. Fix the code (or the script's expectations if the contract changed deliberately) and re-run.
