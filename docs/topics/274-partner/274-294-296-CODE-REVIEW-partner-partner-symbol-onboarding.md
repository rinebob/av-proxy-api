**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** #294  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Task:** #296  
**Domain:** PARTNER  
**Type:** CODE-REVIEW  
**Status:** Complete  
**Created:** 2026-11-30  
**Last Updated:** 2026-11-30  

# Code Review — Task #296 (Symbol-onboarding service + bulkImport strict-match swap)

## Verdict: PASS

## Scope

- `functions/src/v2/alpha-vantage/services/symbol-onboarding.service.ts` — NEW: `SUPPORTED_SYMBOL_TYPES`, `strictMatchCandidates`, `preferUSRegion`, `resolveSymbolOnboarding`, `OnboardingResolution`
- `functions/tests/v2/alpha-vantage/symbol-onboarding.service.test.ts` — NEW spec (17 tests)
- `functions/src/v2/alpha-vantage/bulk-import/bulk-import-symbols.function.ts` — strict-match swap + typed candidates + stale-comment sweep
- `functions/scripts/verify/partner-296-symbol-onboarding.{ts,md}` — read-only verify (17 PASS) + guide + README row + run-all line

## Pass sequence

```text
First pass complete — Standards MINOR, Spec PARTIAL (AMBIGUOUS_MATCH detail unimplemented per IMPL §Risks; 3 uncovered TEST rows), Thermo-nuclear MINOR (collapsible nested-if, dead ternary, any-cast residue, stale TODO, missing ambiguous-composition test).
Findings applied — detail:String(count) on AMBIGUOUS_MATCH; resolve flattened to preferUSRegion(strictMatch(...)) early-returns; dead ternary → Number(c.matchScore ?? 0) === 1.0; bulkImport candidates typed SvtAvSymbolMatch[] + casts dropped + stale TODO/docstring swept; 4 spec cases added (empty list, numeric score, single passthrough, all-non-US ambiguous); OnboardingResolution JSDoc updated for detail.
Second pass complete — spec 17/17, verify 17 PASS, tsc clean, full suite 1430/1430; all findings resolved in-diff; no new findings.
Convergence: PASS — spec gap fixed and verified; remaining nits recorded.
```

## Test results

`npx jest` — 119 suites / 1430 tests green. `npx tsc --noEmit` — clean. Verify script — 17 PASS, read-only, in run-all.

## Axis summaries

### Standards — MINOR

- `strictMatchCandidates` preserves bulkImport's exact semantics (verified against removed filter); `search` dep matches `AvSymbolSearchHandler.fetch` runtime contract (`response.data`) — right injected seam.
- Judgement nits: `avFields` mapping mirrors bulkImport's `avDoc` (unify if a third consumer appears); `alpha-vantage→partner` type-only import sane (schema owns the contract); resolve/tiebreak have no caller until #298 — justified forward seam, not speculative.
- `as unknown as` on the missing-field fixture justified; verify-script `src.includes` wiring checks brittle-but-acceptable convention.

### Spec — PARTIAL → MET (fixed during review)

- **Found + fixed:** IMPL §Risks — `AMBIGUOUS_MATCH` `detail` carries surviving candidate count → now `{ok:false, reason:'AMBIGUOUS_MATCH', detail:String(matches.length)}`.
- **Found + fixed:** TEST rows uncovered → added empty-candidates, numeric-score coercion, single-match passthrough, all-non-US multi → AMBIGUOUS (preferUSRegion passthrough composition).
- All other criteria verified: tiebreak only on multi-match, bulkImport gained no tiebreak, all 9 `avFields` mapped, resolution order per §3.

### Thermo-nuclear — MINOR (applied)

- Collapsed nested-if — `preferUSRegion` is identity on ≤1-element sets; resolve is now flat `const` + early-returns (verified equivalent on all four input classes).
- Dead ternary removed — `typeof string ? Number : Number(??0)` ≡ `Number(c.matchScore ?? 0)`; identical semantics.
- `candidates as any` / `strictMatches[0] as any` replaced by typed `SvtAvSymbolMatch[]` at the boundary; `best` now typed.
- Stale TODO (queue-doc already implemented) + outdated "Phase 1/follow-up step" docstring swept — the file's touched region is the right place.
- Noted follow-up (out of scope): `AvSymbolSearchHandler.fetch` declares `ApiResponse<…>` but returns `response.data` raw — a declared-type lie worth a future task.
- `preferUSRegion` stays exported (IMPL §3 spec'd it; independently testable).

## Findings by severity

- Critical: none. Major: none remaining (the AMBIGUOUS detail spec gap was found and fixed in-flight).
- Nits (recorded, not blocking): `avFields`/`avDoc` near-duplication; `AvSymbolSearchHandler.fetch` return-type lie (upstream, follow-up); wiring checks via source-string matching (convention-sanctioned brittleness).
