**Topic:** Swing-driven options corpus platform  
**Topic Slug:** swing-driven-options-corpus  
**Issue:** #102  
**Topic Parent:** #102  
**Task:** #267  
**Domain:** OPTIONS-DATA  
**Type:** Code Review  
**Status:** Complete  
**Created:** 2026-11-28  
**Last Updated:** 2026-11-28  

# Code Review — Task #267 (BUG: ts-build per-contract failures have no retry path)

## Scope

Uncommitted working-tree change set for #267:

- `functions/src/v2/historical-options-corpus/services/gcs-retry.ts` (new) — `isTransientGcsError` + `withRetries` + `DEFAULT_IO_RETRY`
- `functions/src/v2/historical-options-corpus/services/time-series-builder.service.ts` — `ioRetry` dep; `readSourceItem` transient-aware CORRUPT retry; `withRetries` wraps per-contract `readLines`/`writeMerged` in `flushBatch`
- `functions/src/v2/historical-options-corpus/handlers/ts-build.core.ts` — throws `ts-build incomplete: {symbol} {range} failedContracts=N` after the `done` log; skips continuation fork on failure
- `functions/tests/v2/historical-options-corpus/gcs-retry.test.ts` (new) + updates to `time-series-builder.service.test.ts`, `ts-build.task.test.ts`
- `functions/scripts/verify/options-data-267-contract-io-retry.ts` + `.md` + README.md row + `run-all.ts` comment

Spec source: issue #267 body (bug report — Expected/Actual + fix options 1+2).

## Standards

- **Fixed:** retry constants duplicated across three sites → `DEFAULT_IO_RETRY` exported from `gcs-retry.ts`, consumed by `withRetries` and the builder ctor.
- **Fixed:** exported functions lacked JSDoc (project-guidelines requires JSDoc on all functions) — both exports documented.
- **Fixed:** `'retryable'` substring pattern would classify "not retryable" errors as transient — removed; permanent-guard test added.
- **Fixed:** classifier only read numeric `error.code`; node/undici string codes (`ECONNRESET`, `UND_ERR_*`) added via `TRANSIENT_ERR_CODES`.
- **Fixed:** verify script wrote `.devin/tmp/` output without `mkdirSync` (sibling 229 script creates it) — added.
- **Documented (judgement call):** nested retry layering — `writeLines` already retries `file.save` 3× internally; the outer `withRetries` adds coverage for the merged read + broader classes. Comment added at the call site; worst case bounded (outer × inner × queue maxAttempts).
- **Noted:** `time-series-builder.service.ts` is ~450 lines — past the 400-line "strong smell" line, under the 500 cap. Growth is small; a dedicated split isn't warranted by this change alone.
- **Contract baseline PASS:** `entries:list` body shape byte-matches the proven 229 script; adapter call signatures match; mocked `targetGcs` contract verified separately by the prod verify script.

## Spec

All spec'd mechanics verified in code:

- **Option 1 (per-contract retry):** `withRetries` (3 attempts, exp backoff + jitter, transient-only) wraps `readLines` and `writeMerged`; `failedContracts` only counts post-exhaustion failures.
- **Option 2 (fail the task):** throw propagates through `handleTsBuildTask` → `onTaskDispatched` rejects → non-2xx → Cloud Tasks retries; the spec-required retry guard is the existing queue `maxAttempts: 3`. `done` is logged before the throw so repair enumeration still sees the report; continuation is not forked on failure (the retried attempt replays the range; `writeMerged` dedup makes replay idempotent).
- **Option 3 (auto-repair sweep):** alternative, not required — deferred.

Advisory (spec-adjacent): the manual HTTP trigger still returns `200 ok:true` when `failedContracts > 0` — the spec covered the task path only; operators should know that response can carry failures.

## Thermo-Nuclear

- **MAJOR — fixed:** source-side transient failures still gapped silently — `GcsCorpusAdapter.readItem` folds transport errors into `CORRUPT`, counted in `corruptDates` but never retried or task-failed (same silent-gap class, one layer up). Now `readSourceItem` rethrows transient `CORRUPT` reasons through `withRetries`; genuine corruption still counts once. Two new tests cover both branches.
- **MAJOR — dispositioned:** permanent per-contract failures burn full-range replays (≤3 task attempts). Bounded by queue `maxAttempts`; the loud failure is the alerting mechanism by design. An alert channel that doesn't multiply retries is future work, not a blocker.
- **Minor — fixed:** duplicated transient classification (adapter `RETRYABLE_NETWORK_CODES` vs `isTransientGcsError`) documented; test assertion gaps closed (readLines call-count, `failed`/`done` event assertions); backoff jitter added (200-wide callers no longer retry in lockstep); thrown message now carries `symbol`/`range`.
- **Minor — out of scope:** `extractFailedBuilds` (shipped #229 code) keeps max `failedContracts` per (symbol,range); a self-healed retry's `failedContracts:0` done-event leaves the range listed "unhealed". Latest-wins would sharpen triage — follow-up, not in this diff's scope.
- **Nits — dispositioned:** `builder.symbol.done` event name now drifts (fires before task failure) — acceptable, repair enumeration depends on the name; `createTimeSeriesBuilderService` doesn't expose `ioRetry` — intended: prod uses `DEFAULT_IO_RETRY`, tests inject via ctor.

## Test results

- Full suite: **110 suites / 1,306 tests — all green**; `tsc --noEmit` clean.
- Prod verification (real log data): `options-data-267-contract-io-retry.ts` classified **13,422 real prod error entries → 99.99% transient**; the sole permanent entry is a genuine `Invalid Credentials`. The script itself caught three prod-only error shapes during development (truncated `reason:` tails, empty-reason io wrappers, raw HTML LB pages) — all now classified correctly.
- **Post-review addendum (2026-11-28, second session):** a parallel implement session re-ran the verify on a fresh 14-day window (21,922 entries) and caught a fourth prod-only shape — `request to <url> failed, reason:` messages **truncated mid-URL** before the `failed`/`reason:` tail (AVGO 2026-11-27 entries, ~7.6% of the window). Added `'request to'` to `TRANSIENT_PATTERNS` + test row; re-verify on the merged tree: **21,921/21,922 transient (100.00%)** — sole permanent = genuine `Invalid Credentials`. Recorded here as finding #15 so the shipped diff is fully accounted for.

## Pass sequence

```text
First pass complete — 2 majors (CORRUPT-transient silent gap; duplicated retry constants) + cluster of minors (classifier blind spots, 'retryable' substring, missing JSDoc/mkdirSync, undocumented nested retries, test gaps, no jitter). All majors and actionable minors fixed in this pass.
Second pass complete — every first-pass finding dispositioned (fixed / documented / out-of-scope); no new findings in the remediation diff; full suite re-run green.
Convergence: PASS — union of three axes covers the change; remaining items are documented tradeoffs or flagged follow-ups.
```

## Verdict

**PASS**

## Review findings register

| # | Severity | Finding | Disposition |
|---|---|---|---|
| 1 | major | Source-read transient → CORRUPT → silent gap | Fixed: `readSourceItem` + `withRetries` |
| 2 | major | Retry constants in 3 places | Fixed: `DEFAULT_IO_RETRY` |
| 3 | major | Permanent failures burn range replays | Dispositioned: bounded; loud failure is the alert |
| 4 | minor | `'retryable'` matches "not retryable" | Fixed: pattern removed + guard test |
| 5 | minor | String `error.code`s ignored | Fixed: `TRANSIENT_ERR_CODES` |
| 6 | minor | Nested retry layers undocumented | Fixed: call-site comment |
| 7 | minor | Missing `mkdirSync` in verify script | Fixed |
| 8 | minor | Missing JSDoc on exports | Fixed |
| 9 | minor | Test assertion gaps | Fixed: call-count + event assertions |
| 10 | minor | No backoff jitter | Fixed |
| 11 | minor | Throw lacked symbol/range | Fixed |
| 12 | minor | Repair enumeration over-reports (latest-wins) | Out of scope — #229 code, follow-up candidate |
| 13 | nit | File >400 lines / `done` event naming / `ioRetry` factory knob | Dispositioned |
| 14 | advisory | Manual HTTP trigger returns 200 with `failedContracts>0` | Flagged to operator |
| 15 | minor | Mid-URL-truncated `request to` transport errors classified permanent (post-review, second session) | Fixed: `'request to'` pattern + test row; prod share 100% |
