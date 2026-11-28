**Topic:** Swing-driven options corpus platform  
**Topic Slug:** swing-driven-options-corpus  
**Issue:** #268  
**Topic Parent:** #102  
**Task:** #267  
**Domain:** OPTIONS-DATA  
**Type:** UAT  
**Status:** Complete  
**Created:** 2026-11-28  
**Last Updated:** 2026-11-28  

# UAT — Task #267 (ts-build per-contract retry + fail-loud)

## Scope

Bug fix to `processHistoricalOptionsTsBuildTask` (the ts-build worker): per-contract
GCS read/write failures were swallowed into `failedContracts` while the task reported
success — nightly silent gaps in `time-series/v1/{symbol}/{contractID}.jsonl`.
Acceptance criteria from issue #267:

1. A contract observation that fails mid-build is retried — per-contract inside the
   build (bounded backoff, transient errors only).
2. If failures remain after retries, the task returns non-2xx so Cloud Tasks retries
   the range (`writeMerged` dedup makes replay idempotent; queue `maxAttempts: 3` is
   the guard).
3. Repair enumeration (Task #229's script, keys on `builder.symbol.done` +
   `failedContracts` in `done` reports) keeps working — the report must still be
   emitted before the task fails.

Out of scope (spec alternative, not required): option-3 scheduled auto-repair sweep.

## Prerequisites

- Repo `av-proxy-api`, branch `prod`, `cd functions`
- `npx jest` / `npx tsc --noEmit` (no emulator needed — tests are dependency-injected)
- For S1 only: `GCLOUD_PROJECT=alpha-vantage-proxy-api`, ADC with `logging.read`,
  and on this host `NODE_OPTIONS='--require C:\Users\bob\.config\node\ipv4-only.cjs'`

## Getting to the feature

The change is inside the Cloud Tasks worker — there is no UI route. All checks are
command-line:

```powershell
cd C:\aa\projects\av-proxy-api\functions
```

## Automated evidence

| Evidence | Command | Result |
|---|---|---|
| Unit + integration tests | `npx jest` | 110 suites / 1,306 tests — all green |
| Typecheck | `npx tsc --noEmit` | clean (exit 0) |
| Prod classifier coverage | `scripts/verify/options-data-267-contract-io-retry.ts` | 13,422 real prod io-error entries → 99.99% transient; sole permanent entry = genuine `Invalid Credentials` |
| Review doc | `102-102-267-CODE-REVIEW-*.md` | PASS — 3 axes |

## Scenarios

### S1 — Classifier coverage vs real prod errors

Confirms criterion 1's precondition: the retry only works if real prod failures
classify as transient.

- **Steps:** `scripts/verify/options-data-267-contract-io-retry.ts` (read-only; ~15 min
  quota-throttled log read). Re-classification of the saved artifact
  `.devin/tmp/options-data-267-io-errors.json` reproduces instantly.
- **Expected:** `=== All verification checks passed ===`; transient share ≥ 90%;
  permanent-classified list contains only genuine non-retryable errors.
- **Result:** **PASS** — 13,421/13,422 transient (99.99%); sole permanent =
  `Read failed ... QQQ250106C00534000.jsonl: Invalid Credentials`. Artifact written.

### S2 — Per-contract retry heals transient failures in place

- **Steps:** `npx jest tests/v2/historical-options-corpus/time-series-builder.service.test.ts`
- **Expected:** `retries a transient read failure and heals the contract in place`
  passes — a one-shot `socket hang up` read produces `failedContracts: 0`,
  `processedContracts: 2`, zero errors. `isolates a per-contract read failure`
  asserts retry exhaustion (3 attempts) before counting.
- **Result:** **PASS** — suite green; `readLines` call-count assertion added during review.

### S3 — Residual failures fail the task (non-2xx → Cloud Tasks retry)

- **Steps:** `npx jest tests/v2/historical-options-corpus/ts-build.task.test.ts`
- **Expected:** `fails the task when the report has failedContracts` — rejects with
  `failedContracts`, emits `done` first (repair enumeration intact) then `failed`,
  releases the symbol lease.
- **Result:** **PASS** — `done` and `failed` event assertions added during review.

### S4 — No continuation fork on failure; full range replays

- **Steps:** same suite — `does NOT fork a continuation when failing`.
- **Expected:** with `failedContracts>0` and `resumeDate` set, `enqueueTask` is NOT
  called; the Cloud Tasks retry replays `[startDate,endDate]` and forks its own
  continuation if the budget trips.
- **Result:** **PASS**.

### S5 — Transient vs genuine CORRUPT on source reads

- **Steps:** `time-series-builder.service.test.ts` — `retries a transient CORRUPT
  source read` + `does not retry genuine corruption`.
- **Expected:** `CORRUPT` with a transport reason retries then FOUNDs;
  `Checksum mismatch` counts `corruptDates` once without retry.
- **Result:** **PASS** (added during code review).

### S6 — Permanent errors fail fast, not retried

- **Steps:** `npx jest tests/v2/historical-options-corpus/gcs-retry.test.ts`
- **Expected:** `Invalid Credentials` (real prod entry), `permission denied`,
  `not retryable` all classify permanent; `withRetries` rejects without retrying.
- **Result:** **PASS**.

## Manual UI/UX refinement pass

Not applicable — no user-facing surface. The observable surfaces are Cloud Logging
events (`builder.symbol.done`, `done`, `failed`) and Cloud Tasks console retry
behavior, covered by S3/S4 and the post-deploy checks below.

## Post-deploy verification (run after `/proj ship`, not a gate item)

- [ ] Watch a normal nightly `builder.symbol.done` — `failedContracts: 0`, task completes.
- [ ] If a residual-failure task occurs: Cloud Tasks console shows retry attempts;
      `failed` log carries `ts-build incomplete: {symbol} {range} failedContracts=N`.
- [ ] Next morning: `options-data-229-ts-build-repair.ts --since <night>` → expect
      ~zero new `failedContracts>0` modulo genuinely-corrupt inputs.
- [ ] Final repair `--enqueue` pass drains residual backlog on the fixed worker.

## Findings

- None blocking. Advisories recorded in the code-review findings register:
  (#12) `extractFailedBuilds` over-reports self-healed ranges — follow-up candidate;
  (#14) manual HTTP trigger returns `200 ok:true` with `failedContracts>0` —
  spec covered the task path only.

## Traceability

| Acceptance criterion (issue #267) | Scenario |
|---|---|
| 1. Per-contract retry, count only after exhaustion | S1, S2, S5, S6 |
| 2. Residual failures → non-2xx → Cloud Tasks retry; idempotent replay; max-retry guard | S3, S4 |
| 3. Repair enumeration unaffected (done-before-throw) | S3 |

## Regression / smoke

- [x] Full jest suite green — no regressions in 109 other suites
- [x] `done` log payload unchanged (still carries `failedContracts`) — repair tooling compatible
- [x] `corruptDates`/`missingDates` semantics preserved (genuine corruption still counts)

## Verdict

**PASS** — all six scenarios green with evidence; no UI surface; post-deploy checks
listed for the ship/ops window.

## Results log

| Scenario | Result | Evidence |
|---|---|---|
| S1 classifier coverage | PASS | verify script: 13,422 entries, 99.99% transient, `=== All verification checks passed ===` |
| S2 per-contract retry | PASS | `time-series-builder.service.test.ts` green |
| S3 fail-loud task | PASS | `ts-build.task.test.ts` green (`done`→`failed` asserted) |
| S4 no-continuation-on-fail | PASS | `ts-build.task.test.ts` green |
| S5 CORRUPT vs transient | PASS | `time-series-builder.service.test.ts` green |
| S6 permanent fail-fast | PASS | `gcs-retry.test.ts` green |
