# Verification Scripts

Scripts that verify task implementations against the real environment. These are **not** part of the test suite — they are run manually on-demand and hit real systems (prod Firestore, prod APIs), not mocks or emulators.

## Why verification scripts exist

Unit tests verify behavior with mocked dependencies. They confirm the code does what we expect *given certain inputs*. But they don't confirm the code actually works when run for real — that the imports resolve, the types compile, the Firestore paths are correct, the API responses match the expected shape, and the pipeline stages connect end-to-end.

Verification scripts close that gap. Each script targets a **distinct part of the pipeline** a task touches (ingestion, transform, persistence, API response, external integration) and confirms it works against the real environment. A task is not done until every pipeline stage it touches has a passing verification script.

This project has a single environment (no dev/staging — see README.md), so these scripts hit prod directly. They must stay deliberate, on-demand invocations — never wired into CI or `npm test`.

## How to run them

### Prerequisites

Build the shared package first if it has changed since the last build:

```bash
cd functions
npm run copy-shared
```

This compiles `shared/` and copies the output to `functions/lib/shared/` so the `@shared/*` path alias resolves at runtime.

### Run a single script

```bash
cd functions
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/{script-name}.ts
```

The `-r tsconfig-paths/register` flag resolves the `@shared/*` and `../src/*` path aliases at runtime. The `-P scripts/tsconfig.json` flag uses the scripts tsconfig which has the correct path mappings for script execution.

### Run all scripts

```bash
cd functions
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/run-all.ts
```

This runs every verification script in dependency order and reports a pass/fail summary. Use this to re-verify the full pipeline after changes that span multiple tasks.

### What a passing result looks like

Each script prints `PASS: {description}` for each check and ends with:

```
=== All verification checks passed ===
```

The run-all script prints a summary:

```
========== Summary ==========
Passed: N/N
Failed: 0/N
```

### What a failing result looks like

A failing script prints `FAIL: {description}` and exits with code 1. The run-all script continues to the next script and reports the failure in the summary.

Treat a failing verification script like a failing test — fix the code (or the script if its expectations were wrong) and re-run until it passes.

## What they verify

Each script targets a specific pipeline stage for a specific task. The table below maps scripts to tasks and pipeline stages.

### SHARED area (types, config, enums)

SHARED verification scripts confirm that the shared package exports the correct types, enums, and config at runtime. They import from `@shared/alpha-vantage` (the compiled barrel export) and assert that:

- Enums have the expected values
- Mapping objects map keys to the correct values
- TypeScript types compile and accept the correct field shapes
- Nullable fields accept `null`
- Empty-string fields accept empty strings

These scripts do **not** hit Firestore or external APIs — they're pure import + shape verification. The real-environment aspect is that they import from the compiled shared package, not from source, so they confirm the build output is correct. (Exception: `options-data-219` additionally performs one read-only prod `tracked-symbols` query to exercise the codec across the real enabled-symbol universe.)

### BE area (handlers, CSV parser, refresh manager)

BE verification scripts confirm that each pipeline stage works against the real environment:

- **Ingestion:** call the real AV API (with a real API key) and confirm the response is received
- **Transform:** feed a real (or realistic mock) AV response to the handler's `transformResponse` / `fetch` and confirm the output shape is correct
- **Persistence:** confirm `saveAvData` writes to the correct Firestore path (against prod Firestore)
- **Filtering:** confirm the calendar handler filters to tracked symbols correctly (reads real `tracked_symbols` collection)
- **Factory:** confirm `AlphaVantageHandlerFactory.createHandler()` returns the correct handler instance for each endpoint
- **Refresh manager:** confirm NOT_SUPPORTED endpoints are processed once, not per-symbol

BE scripts that hit prod Firestore or the AV API require the appropriate credentials to be available in the environment.

## File organization

```
functions/scripts/verify/
├── README.md                              ← this file (top-level index)
├── run-all.ts                             ← run-all mechanism
├── earnings-38-sa-endpoint-types.ts       ← Task #38 verification script
├── earnings-38-sa-endpoint-types.md       ← Task #38 per-task guide
├── {domain}-{task-slug}-{stage}.ts        ← future scripts (naming convention)
└── {domain}-{task-slug}.md                ← future per-task guides
```

### Naming convention

Scripts: `{domain}-{task-slug}-{stage}.ts`

- `domain` — the Topic's domain label, lowercased (e.g., `earnings`)
- `task-slug` — the task number + short slug (e.g., `38-sa-endpoint-types`)
- `stage` — the pipeline stage this script covers (e.g., `ingest`, `persist`, `transform`)

Example: `earnings-43-calendar-handler-ingest.ts` — Task #43, calendar handler, ingestion stage.

Guides: `{domain}-{task-slug}.md` — one per task, documenting every verification script written for that task.

## Per-task guides

Each task that has verification scripts gets a `{domain}-{task-slug}.md` guide in this directory. The guide documents:

- Every script written for that task
- The exact command to run each script
- Every flag/argument it accepts
- What a passing result looks like
- What a failing result looks like
- Setup/teardown notes (test data to create/clean up)

## Scripts by task

| Task | Script | Pipeline Stage | Guide |
|---|---|---|---|
| #38 | `earnings-38-sa-endpoint-types.ts` | SHARED: enum + types import verification | [earnings-38-sa-endpoint-types.md](earnings-38-sa-endpoint-types.md) |
| #39 | `earnings-39-config-changes.ts` | SHARED: config values + implemented endpoints verification | [earnings-39-config-changes.md](earnings-39-config-changes.md) |
| #40 | `earnings-40-csv-parser.ts` | BE: CSV parser utility verification | [earnings-40-csv-parser.md](earnings-40-csv-parser.md) |
| #41 | `earnings-41-earnings-handler.ts` | BE: EARNINGS handler transform verification | [earnings-41-earnings-handler.md](earnings-41-earnings-handler.md) |
| #42 | `earnings-42-earnings-estimates-handler.ts` | BE: EARNINGS_ESTIMATES handler transform verification | [earnings-42-earnings-estimates-handler.md](earnings-42-earnings-estimates-handler.md) |
| #43 | `earnings-43-earnings-calendar-handler.ts` | BE: EARNINGS_CALENDAR handler fetch/parse/filter/save verification | [earnings-43-earnings-calendar-handler.md](earnings-43-earnings-calendar-handler.md) |
| #44 | `earnings-44-factory-registration.ts` | BE: Factory registration + isGlobalEndpoint helper verification | [earnings-44-factory-registration.md](earnings-44-factory-registration.md) |
| #97 | `symbol-manager-97-companyinfo-writeback.ts` | BE: companyInfo marketCap/beta write-back (transform + persistence) | [symbol-manager-97-companyinfo-writeback.md](symbol-manager-97-companyinfo-writeback.md) |
| #98 | `symbol-manager-98-sortable-fields.ts` | BE: sortBy whitelist + composite index + ordering verification | [symbol-manager-98-sortable-fields.md](symbol-manager-98-sortable-fields.md) |
| #99 | `backfill/backfill-companyinfo-numbers.ts` (mutating, not in run-all) | BE: one-time marketCap/beta backfill — dry-run/re-run idempotency | [symbol-manager-99-backfill.md](symbol-manager-99-backfill.md) |
| #122 | `options-data-122-zigzag-engine.ts` | SHARED: compiled zigzag engine on real daily bars (transform) | [options-data-122-zigzag-engine.md](options-data-122-zigzag-engine.md) |
| #123 | `options-data-123-swing-set-types.ts` | SHARED: paramsId + corpus config + SwingSetDoc assembly (transform) | [options-data-123-swing-set-types.md](options-data-123-swing-set-types.md) |
| #124 | `options-data-124-swing-set-data-layer.ts` *(mutating, not in run-all)* | BE: DailyAdjustedReader + SwingSetRepository (ingestion + persistence; writes + deletes temp ZZTEST doc) | [options-data-124-swing-set-data-layer.md](options-data-124-swing-set-data-layer.md) |
| #125 | `options-data-125-swing-set-generation.ts` *(mutating, not in run-all)* | BE: SwingSetGenerationService end-to-end (writes + deletes the corpus doc) | [options-data-125-swing-set-generation.md](options-data-125-swing-set-generation.md) |
| #126 | `options-data-126-swing-set-task.ts` *(mutating, not in run-all)* | BE: generateSwingSetsTask internals — optionsEnabled enqueue gate, freshness skip, invalid-payload ack | [options-data-126-swing-set-task.md](options-data-126-swing-set-task.md) |
| #127 | `options-data-127-swing-set-sweep.ts` *(mutating, not in run-all)* | BE: runSwingSetSweep — optionsEnabled enumeration, freshness skip, force/subset gating, per-symbol isolation | [options-data-127-swing-set-sweep.md](options-data-127-swing-set-sweep.md) |
| #138 | `options-data-138-optionable-probe.ts` *(mutating, not in run-all)* | BE: OptionableProbeService — probe + persist round-trip on an already-probed symbol | [options-data-138-optionable-probe.md](options-data-138-optionable-probe.md) |
| #139 | `options-data-139-on-add-probe.ts` *(mutating, not in run-all)* | BE: ingestion defaults + on-add probe transition core gates (no-transition/already-probed/probed) | [options-data-139-on-add-probe.md](options-data-139-on-add-probe.md) |
| #148 | `options-data-148-swing-set-smoke.ts` *(read-only, not in run-all)* | Post-deploy smoke: deployed backfillSwingSets + functions:list presence via x-admin-secret | [options-data-148-swing-set-smoke.md](options-data-148-swing-set-smoke.md) |
| #153 | `options-data-153-enable-seed-fanout.ts` *(mutating, not in run-all)* | BE: pivot-seed fanout — real task dispatch + worker terminal statuses on a gated probe symbol | [options-data-153-enable-seed-fanout.md](options-data-153-enable-seed-fanout.md) |
| #154 | `options-data-154-corpus-sweep.ts` *(mutating, not in run-all)* | BE: coverage-diff seeding + superseded-interim GCS delete + provenance retention | [options-data-154-corpus-sweep.md](options-data-154-corpus-sweep.md) |
| #155 | `options-data-155-pivot-backfill.ts` *(read-only, not in run-all)* | BE: pivot-source backfill dry-run — per-symbol plan/diff report, zero writes | [options-data-155-pivot-backfill.md](options-data-155-pivot-backfill.md) |
| #156 | `options-data-156-corpus-coverage.ts` *(read-only, not in run-all)* | BE: live corpus coverage report — plan/GCS diff + run-item status fold per symbol/date | [options-data-156-corpus-coverage.md](options-data-156-corpus-coverage.md) |
| #168 | `options-data-168-symbol-metric-types.ts` | SHARED: symbol-metrics contract types + field whitelist on the compiled package | [options-data-168-symbol-metric-types.md](options-data-168-symbol-metric-types.md) |
| #169 | `options-data-169-iv30-computer.ts` *(read-only, not in run-all — needs ADC + corpus bucket)* | BE: IV30 computer on real prod chain + close bar → plausible iv30 | [options-data-169-iv30-computer.md](options-data-169-iv30-computer.md) |
| #170 | `options-data-170-compute-for-date.ts` *(⚠ mutating, not in run-all)* | BE: real computeForDate round trip — corpus → close → registry → symbol-metrics write + read-back + idempotent recompute | [options-data-170-compute-for-date.md](options-data-170-compute-for-date.md) |
| #173 | `options-data-173-iv-metrics-endpoint.ts` *(⚠ mutating step, not in run-all)* | BE: full pipeline → deployed partnerIvMetricsV2 — range/point reads, metrics filter, 401/404/OPTIONS_NOT_ENABLED | [options-data-173-iv-metrics-endpoint.md](options-data-173-iv-metrics-endpoint.md) |
| #190 | `options-data-190-iv-rank.ts` *(⚠ mutating step, not in run-all)* | BE: rank pass → day-entry fields + `iv-rank-latest` doc → deployed partnerIvRankV2 — sorted table, minN, 401/400 paths | [options-data-190-iv-rank.md](options-data-190-iv-rank.md) |
| #180 | `options-data-180-consumer-iv-metrics.ts` *(read-only smoke, not in run-all)* | BE: deployed getIvMetricsV2 — 401/405/CORS unauth path; token path: range/point reads, metrics filter, 404, optionsEnabled=false → 200 (no gate) | [options-data-180-consumer-iv-metrics.md](options-data-180-consumer-iv-metrics.md) |
| #140 | `options-data-140-set-options-enabled.ts` *(mutating, not in run-all)* | BE: curation core — not-found gate, enable→enqueue, idempotent re-enable, disable | [options-data-140-set-options-enabled.md](options-data-140-set-options-enabled.md) |
| #142 | `options-data-142-list-flag-filtering.ts` *(read-only, not in run-all)* | Post-deploy: partnerListTrackedSymbolsV2 ?optionable=/?optionsEnabled= filtering via real OIDC | [options-data-142-list-flag-filtering.md](options-data-142-list-flag-filtering.md) |
| #119 | `ops-119-firestore-indexes.ts` | OPS: firestore.indexes.json ↔ prod drift check | [ops-119-firestore-indexes.md](ops-119-firestore-indexes.md) |
| #204 | `ops-sms-alerts-204-emit-alert.ts` *(mutating, not in run-all)* | OPS: emitOpsAlert canonical log + audit doc write/read-back + dedupe overwrite (writes + deletes ops-alerts/verify:* doc) | [ops-sms-alerts-204-emit-alert.md](ops-sms-alerts-204-emit-alert.md) |
| #205 | `ops-sms-alerts-205-compose-texts.ts` | OPS: message composer — all signoff/exception text types composed + length/leak/content checks | [ops-sms-alerts-205-compose-texts.md](ops-sms-alerts-205-compose-texts.md) |
| #206 | `ops-sms-alerts-206-send-once-guard.ts` *(mutating, not in run-all)* | OPS: send-once guard — claim/second-claim/concurrent-claim + run-doc stamp (writes + deletes ops-alert-claims/verify:* + scratch run doc) | [ops-sms-alerts-206-send-once-guard.md](ops-sms-alerts-206-send-once-guard.md) |
| #207 | `ops-sms-alerts-207-intraday-signoff.ts` *(mutating, not in run-all)* | OPS: intraday tick signoff end-to-end — claim/emit/dedupe + run-doc stamp + non-tick gate (writes + deletes intraday-runs/verify-* + claim + audit docs) | [ops-sms-alerts-207-intraday-signoff.md](ops-sms-alerts-207-intraday-signoff.md) |
| #208 | `ops-sms-alerts-208-post-a-signoff.ts` *(mutating, not in run-all)* | OPS: POST-A signoff — partial/full sibling gate + claim/emit/dedupe + B/C gate (writes + deletes realtime-runs/verify-* siblings + claim + audit docs) | [ops-sms-alerts-208-post-a-signoff.md](ops-sms-alerts-208-post-a-signoff.md) |
| #209 | `ops-sms-alerts-209-post-bc-watchdog.ts` *(mutating, not in run-all)* | OPS: POST B/C watchdog — B no_jobs/pdr_missing + C retry-target resolution + calendar gate (writes + deletes realtime-runs + realtime-health probes for 2026-12-30; **requires GCLOUD_PROJECT=alpha-vantage-proxy-api**) | [ops-sms-alerts-209-post-bc-watchdog.md](ops-sms-alerts-209-post-bc-watchdog.md) |
| #210 | `ops-sms-alerts-210-watchdog-exceptions.ts` *(mutating, not in run-all)* | OPS: watchdog exception events — run_missing/pdr_missing/orchestrator_no_start audit + claim docs, send-once dedupe, run-doc stamp, no-fabrication (writes + deletes probes across realtime-runs, intraday-runs, health, ops-alerts + ops-alert-claims for 2026-12-30; **requires GCLOUD_PROJECT=alpha-vantage-proxy-api**) | [ops-sms-alerts-210-watchdog-exceptions.md](ops-sms-alerts-210-watchdog-exceptions.md) |
| #211 | `ops-sms-alerts-211-sms-delivery.ts` *(mutating + sends a real SMS, not in run-all)* | OPS: Twilio delivery — probe `ops-alerts` doc → `delivery.status: sent` + real SMS on the operator phone (e2e = deployed trigger; local = direct sender w/ env creds; **requires GCLOUD_PROJECT=alpha-vantage-proxy-api** + provisioned Twilio secrets) | [ops-sms-alerts-211-sms-delivery.md](ops-sms-alerts-211-sms-delivery.md) |
| #219 | `options-data-219-pick-grid-types.ts` | SHARED: pick-grid (380 cells) + cellId codec round-trip across real optionsEnabled universe (~49k ids) | [options-data-219-pick-grid-types.md](options-data-219-pick-grid-types.md) |
| #221 | `options-data-221-pick-cells.ts` | BE: picker core — oracle cross-check over real prod chains (7,980 cells / 21 days) + report-only golden diff | [options-data-221-pick-cells.md](options-data-221-pick-cells.md) |
| #222 | `options-data-222-cell-writer.ts` *(mutating, not in run-all)* | BE: cell doc writer — merge decision table + header recompute + year sharding + idempotent re-run (writes + deletes ZZTEST-put-20-45/years/{2099,2100} docs) | [options-data-222-cell-writer.md](options-data-222-cell-writer.md) |
| #223 | `options-data-223-materialize-picks.ts` *(mutating, not in run-all)* | BE: materialization fanout — real per-symbol materialization (corpus walk → pick → merge) + 380-doc read-back + idempotent re-run (writes the REAL {SYM}-*/years/* docs) | [options-data-223-materialize-picks.md](options-data-223-materialize-picks.md) |
| #220 | `options-data-220-corpus-reconcile.ts` *(dry default read-only; `--execute` mutating — not in run-all, needs GCLOUD_PROJECT + ADC)* | BE: standing coverage reconciler — live enabled set × expected trading days vs stored corpus objects; live-queue suppression, per-symbol counts on one run doc per sweep | [options-data-220-corpus-reconcile.md](options-data-220-corpus-reconcile.md) |
| #244 | `options-data-244-availability-services.ts` | BE: availability data services — real prod ts-contracts queries (ordering/cap/ranges/expirations/strikeStep) + real corpus-dates listing (~10 min on QQQ, full-collection reads) | [options-data-244-availability-services.md](options-data-244-availability-services.md) |
| #246 | `options-data-246-contract-availability.ts` *(read-only, in run-all)* | BE: deployed partnerContractAvailabilityV1 — 405/401, envelope + entry fields, corpusDates ordering, filter narrowing, 400/404; **requires deploy + SA creds (skips authed checks without them)** | [options-data-246-contract-availability.md](options-data-246-contract-availability.md) |
| #251 | `options-data-251-availability-read-ceiling.ts` | BE: availability read ceiling — wide `strikeGte=0`/`firstObserved` primaries under 60s budget + `truncated` on ceiling (read-only; ~50k Firestore reads on QQQ) | [options-data-251-availability-read-ceiling.md](options-data-251-availability-read-ceiling.md) |
| #225 | `options-data-225-pick-endpoint.ts` *(read-only, not in run-all — needs GCLOUD_PROJECT + ADC)* | BE: pick-doc endpoint handler — validation matrix (off-grid 400s naming param), real prod cell-doc read + envelope, optionsEnabled gate, missing-shard 404 | [options-data-225-pick-endpoint.md](options-data-225-pick-endpoint.md) |
| #226 | `options-data-226-golden-picks.ts` *(read-only — needs ADC for corpus bucket + bars + cell doc)* | BE: golden-file pick verification — regen `QQQ-put-20-45` April window via the prod materialize path (GCS chains + adjusted closes + real writer on in-memory store), strict day-for-day equality vs the golden asset with per-day root-cause classification on any diff, live-doc cross-check; `--write-asset` re-blesses the baseline | [options-data-226-golden-picks.md](options-data-226-golden-picks.md) |
| #227 | `options-data-227-chain-sanity-flags.ts` *(dry default read-only; `--stamp-flags` writes object metadata — not in run-all, needs GCLOUD_PROJECT + ADC)* | BE: chain sanity flags — ref census of stamped `chainFlag`/`chainFlagConfirmed` metadata + payload recount drift report + reconcile dry-run (flagged suspects → `forceRefetch` dispatches, confirmed-empty → thin-chain log) + run-item count fields | [options-data-227-chain-sanity-flags.md](options-data-227-chain-sanity-flags.md) |
| #229 | `options-data-229-ts-build-repair.ts` *(dry default read-only; `--enqueue` re-enqueues failed build tasks — not in run-all, needs GCLOUD_PROJECT + ADC + `logging.read`)* | BE: ts-build repair pass — Cloud Logging census of `failedContracts>0` build tasks + unhealed contract/error triage list + idempotent re-enqueue on `processHistoricalOptionsTsBuildTask` | [options-data-229-ts-build-repair.md](options-data-229-ts-build-repair.md) |
| #267 | `options-data-267-contract-io-retry.ts` *(read-only, not in run-all, needs GCLOUD_PROJECT + ADC + `logging.read`)* | BE: ts-build per-contract retry — classifies real prod `builder.read.error`/`builder.write.error` log entries through `isTransientGcsError`; PASS if ≥90% of real errors are transient | [options-data-267-contract-io-retry.md](options-data-267-contract-io-retry.md) |
| #194 | `options-data-194-run-finalize.ts` *(dry default read-only; `--apply` finalizes drained runs + reaps dead items — not in run-all, needs GCLOUD_PROJECT + ADC)* | BE: corpus run-status finalization — census of non-terminal runs classified DRAINED / STALE-DEAD / LIVE + `reconcileRunFinalization` apply pass (status-only writes, no re-dispatch) | [options-data-194-run-finalize.md](options-data-194-run-finalize.md) |
| #271 | `av-data-271-backfill-seed.ts` *(mutating, not in run-all — needs GCLOUD_PROJECT + ADC)* | BE: saveAvTimeSeriesData appliedSplits seeding — W/M injection stamp on every shard, DAILY provider-sc stamp; writes + deletes symbol-data/VERIFY-271 subtree | [av-data-271.md](av-data-271.md) |
| #271 | `av-data-271-weekly-merge.ts` *(mutating, not in run-all — needs GCLOUD_PROJECT + ADC)* | BE: weekly merge idempotency — no re-division on repeat merges, appliedSplits stamp, single injection on new split; writes + deletes symbol-data/VERIFY-271 subtree | [av-data-271.md](av-data-271.md) |
| #271 | `av-data-271-monthly-merge.ts` *(mutating, not in run-all — needs GCLOUD_PROJECT + ADC)* | BE: monthly merge idempotency — same contract on the all/data doc; writes + deletes symbol-data/VERIFY-271 subtree | [av-data-271.md](av-data-271.md) |
| #272 | `av-data-272-ghost-guard.ts` *(mutating, not in run-all — needs GCLOUD_PROJECT + ADC)* | BE: W/M merge ghost-bar guard — stale-window no-op, prior-week/month heal, cross-shard straddle sweep, monthly revert guard; writes + deletes symbol-data/VERIFY-272 subtree | [av-data-272.md](av-data-272.md) |
| #272 | `av-data-272-ghost-census.ts` *(read-only, not in run-all — needs GCLOUD_PROJECT + ADC)* | BE: one-bar-per-period census across the prod W/M universe — weekly-dup (incl. cross-shard straddles) + monthly-dup + interim-remainder report; `--symbol=` spot check | [av-data-272.md](av-data-272.md) |
| #296 | `partner-296-symbol-onboarding.ts` | BE: symbol-onboarding service — strict match / US tiebreak / allowlist / resolution matrix on the real module + bulkImport wiring check | [partner-296-symbol-onboarding.md](partner-296-symbol-onboarding.md) |
| #297 | `partner-297-add-tracked-endpoint.ts` | BE: partnerAddTrackedSymbolV2 endpoint — doc-state matrix in one transaction (ACCEPTED/ALREADY_TRACKED/REACTIVATED + ordering pin) on the real core + shell wiring (SA-only, no CORS, no AV secret, 405) | [partner-297-add-tracked-endpoint.md](partner-297-add-tracked-endpoint.md) |
| #295 | `partner-295-publish-contract.ts` | BE/SHARED: partner-symbol-added contract — `_source` field + `failed`-status union, validator reasons/intervals/source rules on compiled @shared + real schema | [partner-295-publish-contract.md](partner-295-publish-contract.md) |
| #305 | `api-audit-305-sa-auth-helper.ts` | OPS: SA-only partner auth gate — real tokeninfo + fail-closed aud config | [api-audit-305.md](api-audit-305.md) |
| #305 | `api-audit-305-options-gate.ts` | OPS: optionsEnabled gate — read-only prod tracked_symbols | [api-audit-305.md](api-audit-305.md) |
| #307 | `api-audit-307-partner-migration.ts` | OPS: partner migration — all 17 migrated endpoints: unauth →401, Firebase-iss →403, OIDC-iss →401, OPTIONS →405, no ACAO (post-deploy smoke; not in run-all) | [api-audit-307.md](api-audit-307.md) |
| #306 | `api-audit-306-ops-guard.ts` | OPS: x-admin-secret convergence — all 6 ops triggers: missing/wrong secret →401 Unauthorized envelope (post-deploy smoke; not in run-all) | [api-audit-306.md](api-audit-306.md) |

## Execution order

Run scripts in task dependency order. The dependency chain for the earnings Topic (#33):

1. **#38** (SHARED: enum + types) — no dependencies
2. **#39** (SHARED: config changes) — blocked by #38
3. **#40** (BE: CSV parser) — blocked by #39
4. **#41** (BE: EARNINGS handler) — blocked by #39
5. **#42** (BE: EARNINGS_ESTIMATES handler) — blocked by #39
6. **#43** (BE: EARNINGS_CALENDAR handler) — blocked by #40, #39
7. **#44** (BE: factory + refresh manager) — blocked by #41, #42, #43

Topic #88 (Symbol Manager company overview):

1. **#97** (BE: companyInfo write-back) — no dependencies
2. **#98** (BE: sortBy whitelist + indexes) — blocked by #97 (needs the numeric fields); also requires the composite indexes to be deployed and built
3. **#99** (BE: backfill) — mutating one-time script; run once, then re-verify via #98's script. Not in run-all.

Topic #102 (Swing-driven options corpus):

1. **#122** (SHARED: zigzag engine port) — no dependencies
2. **#123** (SHARED: swing-set types + paramsId + canonical configs) — blocked by #122 (consumes the engine)
3. **#124** (BE: data layer) — blocked by #122, #123; **mutating** — writes a temporary `ZZTEST_*` probe doc and deletes it (not in run-all)
4. **#125** (BE: generation service) — blocked by #124; **mutating** — writes + deletes `{SYMBOL}_{paramsId}` docs (not in run-all)
5. **#126** (BE: task handler) — blocked by #125; **mutating** — writes + deletes `tracked-symbols/ZZTEST` + `ZZTEST_*` docs (not in run-all)
6. **#127** (BE: sweep/backfill) — blocked by #126; **mutating** — same ZZTEST pattern; baseline sweep regenerates real stale enabled symbols (not in run-all)
7. **#128** (BE: partner read endpoint) — blocked by #125; **mutating** — same ZZTEST pattern (not in run-all)
8. **#267** (BE: ts-build per-contract retry) — no dependencies; read-only classifier check against real prod io-error logs (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC + `logging.read`)

Topic #118 (Repo & deploy hygiene):

1. **#119** (OPS: index drift check) — no dependencies; run after any index deploy or suspected drift

Topic #213 (Options Corpus Bulk Ingest — delta-pick grid):

1. **#219** (SHARED: grid config + cellId codec) — no dependencies; read-only
2. **#221** (BE: picker core) — blocked by #219 (grid + types); read-only
3. **#222** (BE: cell doc writer) — blocked by #219 (doc schema + guards); **mutating** — writes + deletes `options-delta-picks/ZZTEST-put-20-45/years/{2099,2100}` docs (not in run-all)
4. **#223** (BE: materialization fanout) — blocked by #221 (picker) + #222 (writer); **mutating** — writes the REAL `options-delta-picks/{SYM}-*/years/*` docs for the target symbol — the materialization artifact itself, not a probe (not in run-all)
5. **#244** (BE: availability data services) — blocked by #243 (shared types + parser); read-only (slow on QQQ — full ts-contracts scans)
6. **#246** (BE: deployed availability endpoint) — blocked by #245 (handler + wiring; requires a functions deploy); read-only — authed checks skip without SA creds
7. **#251** (BE: availability read ceiling) — blocked by #244 (service); read-only — wide-primary scans on QQQ (~50k reads) prove the scanned-doc ceiling + `truncated`
8. **#220** (BE: standing coverage reconciler) — no dependencies; dry default read-only diff report, `--execute` writes a real run doc + enqueues seed tasks for uncovered gaps (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC, `FIREBASE_SERVICE_ACCOUNT_ID` for execute)
9. **#225** (BE: pick-doc endpoint) — blocked by #223 (needs real cell docs); read-only handler invocation against prod `options-delta-picks` (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC)
10. **#226** (BE: golden-file pick verification) — blocked by #223 (materialization path); read-only regen + strict day-for-day equality vs the golden asset, root-cause classification on any diff (in run-all; needs ADC for the corpus bucket, `symbol-data` bars, and the cell doc)
11. **#227** (BE: chain sanity flags) — blocked by #220 (reconciler consumes the flags); dry default read-only census + recount drift + reconcile dry-run, `--stamp-flags` writes `chainFlag` object metadata for pre-flagging-code suspects (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC)
12. **#229** (BE: ts-build repair pass) — no dependencies; run after the 2026 ts-build drain completes; dry default read-only failed-build census + unhealed triage, `--enqueue` re-enqueues the failed (symbol, date-range) tasks (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC + `logging.read`)

Topic #198 (Ops SMS Alerts):

1. **#205** (BE: message composer) — no dependencies; read-only
2. **#204** (BE: canonical alert event + fail-safe emitter) — no dependencies; **mutating** — writes + deletes an `ops-alerts/verify:*` doc (not in run-all)
3. **#206** (BE: send-once guard) — blocked by #204 (claim doc feeds the emitter path); **mutating** — writes + deletes `ops-alert-claims/verify:*` + scratch run doc (not in run-all)
4. **#207** (BE: intraday signoff emission) — blocked by #205 (composer), #206 (guard); **mutating** — writes + deletes `intraday-runs/verify-*` + claim + audit docs (not in run-all)
5. **#208** (BE: POST-A signoff emission) — blocked by #205 (composer), #206 (guard); **mutating** — writes + deletes `realtime-runs/verify-*` siblings + claim + audit docs (not in run-all)
6. **#209** (BE: POST B/C watchdog coverage + calendar gate) — no dependencies; **mutating** — writes + deletes `realtime-runs` + `realtime-health` probes for 2026-12-30 (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** — default ADC resolves the dev `rel-str` project)
7. **#210** (BE: watchdogs emit canonical alert events) — blocked by #204 (emitter), #205 (composer), #206 (guard), #209 (B/C coverage); **mutating** — writes + deletes probes across `realtime-runs`, `intraday-runs`, health docs, `ops-alerts` + `ops-alert-claims` for 2026-12-30 (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`**)

Topic #270 (Time-series data integrity):

1. **#271** (BE: appliedSplits seeding) — no dependencies; **mutating** — writes + deletes `symbol-data/VERIFY-271` + its sa-time-series docs (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC)
2. **#271** (BE: weekly merge idempotency) — run after the seed script (probes exercise the pre-tracking doc state); **mutating** (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC)
3. **#271** (BE: monthly merge idempotency) — same as weekly on the all/data doc; **mutating** (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC)
4. **#272** (BE: ghost-bar merge guard) — **mutating** — writes + deletes `symbol-data/VERIFY-272` subtree (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC)
5. **#272** (BE: ghost-bar census) — **read-only**; full-universe or `--symbol=` spot check; re-run post-reseed to assert repaired symbols are clean (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC)

Topic #290 (API Audit and Remediation):

1. **#305** (BE: SA-only auth helper) — no dependencies; read-only (one bogus token to real tokeninfo; optional real-token check auto-skips without gcloud)
2. **#305** (BE: optionsEnabled gate) — no dependencies; read-only prod `tracked_symbols` reads (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC)
3. **#307** (BE: partner migration) — depends on #305 helper; read-only HTTP rejects on deployed endpoints (run post-deploy)
4. **#306** (BE: ops-secret convergence) — no dependencies; read-only HTTP rejects on deployed ops triggers (run post-deploy)

Run all scripts for a task after the task's implementation is complete and unit tests pass. The run-all script handles ordering automatically.

## Important notes

- **Never wire these into CI or `npm test`.** They hit prod directly. Running them automatically on every commit would mean real side effects on prod on every PR.
- **Run them deliberately.** After implementing a task, run its verification scripts manually to confirm the pipeline works end-to-end.
- **Scripts are committed artifacts.** They live in the repo, are version-controlled, and are committed alongside the implementation code they verify.
- **If a script surfaces an uncovered pipeline stage, write another script for it.** Keep going until every part of the pipeline the task touches is confirmed working, not just the happy path you started with.
| #281 | `historical-options-281-bsm-pricing.ts` | SHARED: BSM-Merton pricing util — compiled-barrel textbook values (call 10.45 / put 5.57), dividend-yield direction, intrinsic at T<=0, non-negative clamp | [historical-options-281-bsm-pricing.md](historical-options-281-bsm-pricing.md) |
| #282 | `historical-options-282-as-traded.ts` *(read-only, not in run-all — needs GCLOUD_PROJECT + ADC)* | SHARED: as-traded series reconstructor — real prod TQQQ 2022 shard read, sc=2 split pinned (38.17→76.34) | [historical-options-282-as-traded.md](historical-options-282-as-traded.md) |
| #283 | `historical-options-283-ohlc-interpolator.ts` | SHARED: OHLC interpolator — compiled-barrel BSM-per-price-point, put max/min candle, null discipline, intrinsic paths, markCheck | [historical-options-283-ohlc-interpolator.md](historical-options-283-ohlc-interpolator.md) |
| #284 | `historical-options-284-interpolation-config.ts` | BE: interpolation config — pinned constants, resolveDividendYield mapped/default, observation open/high/low attach seam | [historical-options-284-interpolation-config.md](historical-options-284-interpolation-config.md) |
Topic #3 (Interpolated Option OHLC Bars):

1. **#281** (SHARED: BSM-Merton pricing util) — no dependencies; read-only pure computation
2. **#282** (SHARED: as-traded reconstructor) — no dependencies; read-only prod TQQQ shard read (not in run-all; **requires `GCLOUD_PROJECT=alpha-vantage-proxy-api`** + ADC)
3. **#283** (SHARED: OHLC interpolator) — no dependencies; read-only pure computation
4. **#284** (BE: interpolation config) — no dependencies; read-only computed checks

