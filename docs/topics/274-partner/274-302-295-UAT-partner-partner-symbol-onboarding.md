**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** #302  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Task:** #295  
**Domain:** PARTNER  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-11-30  
**Last Updated:** 2026-11-30  

# UAT — Publish contract + shared doc fields (#295)

## Scope
The extended `partner-symbol-added` Pub/Sub v1 contract everything downstream uses: `TrackedSymbolV2._source` + `TRACKED_SYMBOL_V2_FIELDS.SOURCE` in shared; `SymbolAddedPayloadV1` gains `status:'ready'|'failed'`, required-on-failed `failureReason` (`SYMBOL_NOT_FOUND`/`UNSUPPORTED_TYPE`/`AMBIGUOUS_MATCH`/`BACKFILL_FAILED` via `SYMBOL_ADDED_FAILURE_REASONS`), and pass-through `source?: string`; validator enforces status-conditional rules.

Task acceptance criteria:
1. `TrackedSymbolV2` + `TRACKED_SYMBOL_V2_FIELDS` carry `_source`; shared build succeeds
2. `SymbolAddedPayloadV1` accepts `ready`/`failed`, `failureReason`, `source`; reason union matches `SYMBOL_ADDED_FAILURE_REASONS`
3. Validator: `failed` without reason throws; `failed` + `availableIntervals:[]` valid; `ready` + empty intervals throws; non-string `source` throws
4. Validator spec covers the extended union (all four reasons + ready regression)

## Prerequisites
- Repo `av-proxy-api` on branch `prod`; shared compiled — `cd functions && npm run copy-shared` already run
- No credentials, services, or seed data needed — all checks are local (jest, tsc, read-only contract verify script)
- Contract-only task: no UI surface, no deployed-function surface, no Firestore/AV calls

## Getting to the feature
No route — backend contract change. Exercise it via command line:
- Verify script: `cd functions && npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/partner-295-publish-contract.ts`
- Validator spec: `cd functions && npx jest tests/v2/partner/symbol-added.schema.test.ts --coverage=false`
- Regression: `cd functions && npx jest --coverage=false && npx tsc --noEmit`

## Automated evidence (executed this session)
- `npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/partner-295-publish-contract.ts` — 13/13 PASS lines, `=== All verification checks passed ===`
- `npx jest` — 1368/1368 tests green
- `npx tsc --noEmit` — clean

## Scenarios

### S1 — Shared `_source` contract on compiled package
- **Confirms:** AC1 — `TRACKED_SYMBOL_V2_FIELDS.SOURCE === '_source'` resolves through the compiled `@shared` barrel (the copy functions actually use)
- **Steps:** run the verify script above; checks `TRACKED_SYMBOL_V2_FIELDS.SOURCE` value and accepts a `_source`-carrying `TrackedSymbolV2` literal
- **Expected:** PASS lines for the `_source` checks
- **Result:** ☒ PASS — verify: `TRACKED_SYMBOL_V2_FIELDS.SOURCE = '_source'` + round-trip PASS lines (2026-11-30)

### S2 — `failed` status contract (all four reasons + rejects)
- **Confirms:** AC2/AC3 — validator accepts each `SYMBOL_ADDED_FAILURE_REASONS` member with `availableIntervals:[]`; rejects `failed` with no reason, unknown reason, and populated intervals
- **Steps:** verify script stages + `it.each(SYMBOL_ADDED_FAILURE_REASONS)` spec cases
- **Expected:** every reason accepted; every malformed failed payload throws with the documented message
- **Result:** ☒ PASS — verify: all four reasons validate, all three reject cases throw expected messages (2026-11-30)

### S3 — `ready` regression + `source` rules
- **Confirms:** AC2/AC3 — `ready` + non-empty intervals still valid; `ready` + empty intervals throws; `ready` + `failureReason` throws; `source` non-empty-string-when-present (non-string and `''` rejected)
- **Steps:** verify script + spec ready/guards describes
- **Expected:** all listed accept/reject outcomes
- **Result:** ☒ PASS — verify + spec: ready regression, empty-intervals/failureReason rejects, source rules (2026-11-30)

### S4 — Spec coverage of the union
- **Confirms:** AC4 — spec exercises all four reasons + ready regression + status-conditional rules
- **Steps:** `npx jest tests/v2/partner/symbol-added.schema.test.ts --coverage=false`
- **Expected:** 15 tests, 0 failures
- **Result:** ☒ PASS — `npx jest tests/v2/partner/symbol-added.schema.test.ts` → 15/15 (2026-11-30)

### S5 — Suite + typecheck regression
- **Confirms:** no neighboring-code breakage; existing `ready` producers (`on-symbol-added`, `company-overview-onboarding`, publisher) still compile + validate
- **Steps:** `npx jest --coverage=false` + `npx tsc --noEmit` in `functions/`
- **Expected:** full suite green, tsc clean
- **Result:** ☒ PASS — `npx jest` → 114 suites/1374 tests; `npx tsc --noEmit` clean (2026-11-30)

## Manual UI/UX refinement pass
- Not applicable — no user-facing surface (contract/types only)
- **Result:** ☒ N/A

## Findings
From code review (all non-blocking, recorded — see CODE-REVIEW doc):
- Minor: `intervalsOk`/`intervalCountOk` readability (schema:74–87) — optional biconditional rewrite; **waived** (correct as-is)
- Nit: edge-test coverage gaps (failed + absent intervals, non-array intervals, base guards) — **waived** (contract asserts the required cases; coverage additions optional)
- Nit: verify script lacks `process.exit(0)` terminator; duplicated Record cast — **waived** (cosmetic)
- Nit: publisher logs `availableIntervals.join(',')` → `''` on failed payloads — **waived** (cosmetic; failed producers land in #298)
- Sequencing note: `failed`/`source`/`_source` have no producers yet — by design; producers land in tasks #296/#298/#299

## Traceability
| Acceptance criterion | Scenario |
|---|---|
| AC1 `_source` on TrackedSymbolV2/FIELDS | S1 |
| AC2 payload union (status/failureReason/source) | S2, S3 |
| AC3 validator status-conditional rules | S2, S3 |
| AC4 spec covers union + regression | S4 |
| No regression | S5 |

## Regression / smoke
- [x] Existing `ready` producers still satisfy the validator (publisher + trigger + overview task) — covered by S5 + Standards axis call-site check

## Verdict
☒ PASS

## Results log
- 2026-11-30 — verify 13/13 PASS; spec 15/15; suite 1374/1374; tsc clean → QA PASS, issue #302 resolved
