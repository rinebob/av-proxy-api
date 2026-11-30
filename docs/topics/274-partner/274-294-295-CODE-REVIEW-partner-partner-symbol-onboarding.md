**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** #294  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Task:** #295  
**Domain:** PARTNER  
**Type:** CODE-REVIEW  
**Status:** Complete  
**Created:** 2026-11-30  
**Last Updated:** 2026-11-30  

# Code Review — Task #295 (Publish contract + shared doc fields)

## Verdict: PASS

## Scope

- `shared/alpha-vantage/av-symbol-search.ts` — `TrackedSymbolV2._source?`, `TRACKED_SYMBOL_V2_FIELDS.SOURCE`
- `functions/src/v2/partner/schemas/symbol-added.schema.ts` — `status:'ready'|'failed'`, `failureReason` union (`SYMBOL_ADDED_FAILURE_REASONS`), `source`, status-conditional validator
- `functions/tests/v2/partner/symbol-added.schema.test.ts` — new spec (12 `it`s / 15 tests)
- `functions/scripts/verify/partner-295-publish-contract.ts` + `.md` guide, README row, `run-all.ts` entry

(Working tree contains unrelated sessions' changes — excluded. Two incidental `consumers`→`partners` comment edits in the diff belong to the vocabulary-cleanup session, not this task.)

## Pass sequence

```text
First pass complete — Standards MINOR, Spec MET, Thermo-nuclear MINOR: no hard violations; validator convoluted-count-check rewrite suggested; edge-case test gaps; failed/source producers correctly deferred to later tasks.
Second pass complete — no new findings; confirmed missing-`availableIntervals`-on-failed rejects correctly, `ready`+`failureReason` rejects, `source` valid on both statuses, all existing ready producers still validate, union of axes covers the whole diff.
Convergence: PASS — no critical/major findings; minors are optional improvements, not blockers.
```

## Test results

`cd functions && npx jest` — 1368/1368 green (run at end of implementation pass on this exact code). `npx tsc --noEmit` — clean. Verify script `partner-295-publish-contract.ts` — 13 PASS lines, read-only, registered in `run-all`.

## Axis summaries

### Standards — MINOR

- Contract baseline: publisher still validates before publish; `status` attribute flows `'ready'|'failed'` automatically (`symbol-added.publisher.ts:38`). Both `ready` producers still satisfy the contract.
- No hard violations: all files well under 500 lines, JSDoc present, spec follows `describe`/`it` conventions with real union values and `it.each`, verify script/guide/README/run-all follow the established convention exactly.
- Judgement calls: `SYMBOL_ADDED_FAILURE_REASONS` / `status:'failed'` / `source` / `_source` have no producers yet — sanctioned contract-first sequencing (producers land in #296/#298/#299). Verify script stages 3–4 mirror the jest spec — sanctioned by the compiled-vs-source verify convention.
- Nits: `publisher.ts:56` logs `availableIntervals.join(',')` → `''` on failed (harmless); script lacks the `process.exit(0)` terminator sibling scripts use (cosmetic); duplicated `as Record<string,string>` cast in script lines 58–59.

### Spec — MET

- Every IMPL §1/§2 requirement verified: `_source` + `SOURCE` field key; failure-reason union; `status` widened; status-conditional `failureReason`/`availableIntervals` rules; `source` non-empty-string rule. All six TEST-doc validator cases asserted.
- Stricter-than-spec rules judged safe sharpenings: `ready`+`failureReason` reject and `failed`+populated-intervals reject match the "Contracts" section of the IMPL doc; empty-`source` reject is verbatim from IMPL §2. No scope creep.
- Deferred (flag, not a gap): TEST-doc's `publishSymbolAddedBatch` attribute assertion for `failed` — owned by the trigger task (#298) when a failed producer exists.

### Thermo-nuclear — MINOR

- `intervalsOk`/`intervalCountOk` (schema:74–87) is correct but convoluted — suggested biconditional rewrite `(length===0) !== (status==='failed')` after a plain array-of-valid check; judged the simplest correct form but not required.
- Edge tests worth adding at some point: `failed` + absent `availableIntervals`, non-array intervals, non-boolean `companyInfoAvailable`, base guards (null/version/symbols/addedAtUTC). All reject correctly today; gaps are coverage, not behavior.
- Discriminated union (`ReadyPayload | FailedPayload`) evaluated and rejected — flat shape + strict validator is the cheaper contract while `failed` producers don't exist; revisit when they land.
- `as readonly string[]` membership cast mirrors the established `resolveTrackedSymbolSortField` idiom — consistent.

## Findings by severity

- Critical: none. Major: none.
- Minor (1): validator conditional readability (schema:74–87) — optional rewrite above.
- Nits (4): unused-producer wiring (expected — #296/#298/#299 own it), publisher join-log cosmetic, missing `process.exit(0)`, duplicated Record cast, plus the edge-test coverage gaps listed above.
