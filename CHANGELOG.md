# Changelog

All notable changes to this project are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/).

## [2026-12-04]

### Added
- [Partner symbol onboarding] 274-299_BE-IMPL-PARTNER: overview-onboarding task core extraction — thin onTaskDispatched shell + companyOverviewOnboardingCore (6 injected seams); _source pass-through; max-attempts → onboarding_failed doc (OVERVIEW_FAILED: reason) + ready/companyInfoAvailable:false publish (_isActive untouched); docCreatedAtMs supersede guard + exists:false zombie-doc guard; safePublish post-write swallow; retryConfig.maxAttempts 1→5 (enqueue-failure strand closed); shared symbol-added-payloads.ts consumed by both cores; firestore-like timestampToMillis promoted; 16-test spec
- [Partner symbol onboarding] 274-299_DOCS-DOCS-PARTNER: CODE-REVIEW PASS (3 axes; exists-resurrect + maxAttempts-1 CRITICALs, publish-in-retryable-try MAJOR fixed in place) + UAT Complete (QA #329)

## [2026-12-03]

### Added
- [Partner symbol onboarding] 274-298_BE-IMPL-PARTNER: onSymbolAdded trigger core extraction — thin onDocumentCreated shell + onSymbolAddedCore (8 injected seams); search-if-unhydrated (type absence → SYMBOL_SEARCH → merge avFields → onboard); every failure class terminal+published — search reject/throw, D/W/M BACKFILL_FAILED (pending dead-end eliminated), retry-enqueue-failure demotion; `_source` pass-through; docCreatedAtMs in overview-retry enqueue; 27-test spec + publisher status-attribute spec (deferred #295 item)
- [Partner symbol onboarding] 274-298_DOCS-DOCS-PARTNER: CODE-REVIEW PASS (3 axes; search-throw CRITICAL + enqueue-strand/docCreatedAtMs-0 MAJORs fixed in place) + UAT Complete (QA #325)
- [API Audit and Remediation] 290-306_BE-IMPL-OPS: Post-deploy ops-guard prod smoke — all 6 ops triggers missing/wrong `x-admin-secret` → 401 + env-gated positive probe on zero-write coverage endpoint
- [API Audit and Remediation] 290-306_DOCS-DOCS-OPS: CODE-REVIEW PASS (3 axes; ~10 MINOR/NIT fixed in-review — timingSafeEqual, WWW-Authenticate, normalizer convergence, smoke false-green hole) + UAT Complete (QA #327 — 18/18 headless probes, 1594 tests)

### Changed
- [API Audit and Remediation] 290-306_BE-REFACTOR-OPS: Ops-surface convergence — all 6 `x-admin-secret` triggers gate through shared `requireAdminSecret` (private `isAdmin`/`process.env` copies deleted); guard rejects 401 `{ok:false,error:'Unauthorized'}` + `WWW-Authenticate` + `timingSafeEqual` (was 403); `triggerFullBackfillJobs` on `defineSecret`; 25 new specs

### Fixed
- [API Audit and Remediation] 290-306_DOCS-DOCS-OPS: Stale 403 ops-guard contract repaired in swing-sets RUNBOOK, corpus UAT, backfill usage-guide, surface-auth-audit + 148/156 verify artifacts

## [2026-12-02]

### Added
- [API Audit and Remediation] 290-307_BE-IMPL-OPS: Consolidate partner error envelope into leaf module (sendPartnerError; auth.ts/handler-base/iv-metrics delegate — resolves #305 review deferral)
- [API Audit and Remediation] 290-307_BE-IMPL-OPS: IV-metrics endpoints to SA-only gate (ivMetrics/ivRank dep retype, hasExpected pre-check dropped)
- [API Audit and Remediation] 290-307_BE-IMPL-OPS: Spread time-series endpoints to SA-only gate
- [API Audit and Remediation] 290-307_BE-IMPL-OPS: Historical-options endpoints to SA-only gate (histOptions/histOptionsContract/contractAvailability)
- [API Audit and Remediation] 290-307_BE-IMPL-OPS: options-delta-picks endpoint to SA-only gate
- [API Audit and Remediation] 290-307_BE-IMPL-OPS: Contract catalog endpoints to SA-only gate (listContracts/contractCatalog)
- [API Audit and Remediation] 290-307_BE-IMPL-OPS: 5 direct-call partner endpoints de-CORS'd + SA gate (timeSeries/trackedSymbols/marketHolidays/intradaySnapshot/companyOverview; OPTIONS ->405)
- [API Audit and Remediation] 290-307_BE-IMPL-OPS: partnerDataReadyPublishV2 secrets mounted — previously-dead OIDC path fixed
- [API Audit and Remediation] 290-307_BE-IMPL-OPS: Post-deploy prod smoke script — 17 endpoints x 11 assertions; not in run-all
- [API Audit and Remediation] 290-307_DOCS-DOCS-OPS: CODE-REVIEW PASS + UAT Complete + verify guide/index
- [Interpolated Option OHLC Bars] 3-284_BE-IMPL-HISTORICAL-OPTIONS: Interpolation config (riskFreeRate=0.04, dividendYields {QQQ:0.005,TQQQ:0}, default 0, roundingDecimals=2, markDivergenceWarnRatio=0.10, underlyingRetryAttempts=1) + resolveDividendYield mapped flag for handler warn-once + optional open/high/low on TimeSeriesApiObservation; BE blueprint #280 task 1
- [Interpolated Option OHLC Bars] 3-284_DOCS-DOCS-HISTORICAL-OPTIONS: Verify script + guide for interpolation config (12 checks, in run-all) + CODE-REVIEW PASS (2 non-blocking minors) + QA #322 + UAT Complete + partner interpolated-ohlc-discovery doc
- [Interpolated Option OHLC Bars] 3-283_SHARED-IMPL-HISTORICAL-OPTIONS: OHLC interpolator + types (interpolateOhlc + interpolatorMarkCheck) in shared/options — InterpolatedOhlc/OhlcObservation/InterpolationParams, max/min put-candle fix, exclusive-DTE T, null-not-fabricate discipline; completes SHARED blueprint #279
- [Interpolated Option OHLC Bars] 3-283_DOCS-DOCS-HISTORICAL-OPTIONS: Verify script + guide for OHLC interpolator (18 compiled-barrel checks, in run-all) + CODE-REVIEW PASS (2 documented blueprint corrections) + QA #321 + UAT Complete
- [API Audit and Remediation] 290-305_BE-IMPL-OPS: SA-only auth helper (authenticateServiceAccount — strict Bearer, Firebase ->403, fail-closed aud ->500, aud mismatch ->403, non-allowlisted ->403, invalid ->401 UNAUTHENTICATED, no CORS) + requireOptionsEnabled gate (404 untracked/403 OPTIONS_NOT_ENABLED) + UNAUTHENTICATED error code; OIDC plumbing moved utils.ts->auth.ts (either unchanged); 17 specs; real-path verify scripts (tokeninfo e2e, prod tracked_symbols gate read)
- [API Audit and Remediation] 290-305_DOCS-DOCS-OPS: Topic #290 thread docs — surface-auth audit, Approved PRD, IMPL+TEST blueprints (BE+FE), CODE-REVIEW PASS (3 axes, 9 fixes), UAT Complete (QA #318)
- [Partner symbol onboarding] 274-297_BE-IMPL-PARTNER: `partnerAddTrackedSymbolV2` endpoint — `addTrackedSymbolCore` doc-state matrix in a single transaction (pending/onboarding_failed → delete+create → 202 ACCEPTED; active → 200 ALREADY_TRACKED incl. price_data_ready; inactive → 200 REACTIVATED; no doc → create → 202, create-conflict → 202); minimal doc has no AV fields (type-absence = trigger search signal) + options-flag defaults + `_source` when supplied; SA-only `authenticateServiceAccount` shell, no CORS, no AV secret; 39-test spec + verify script
- [Partner symbol onboarding] 274-297_DOCS-DOCS-PARTNER: CODE-REVIEW PASS (3 axes — thermo-nuclear found + fixed tx-atomicity MAJOR; deploy-ordering constraint recorded) + QA #323 + UAT Complete
## [2026-11-30]
### Fixed
- [Time-series data integrity] 270-272_BE-BUG-PARTNER: Trading-day helpers no longer misidentify NYSE holidays — `nextTradingDay`/`prevTradingDay` ET-converted the UTC-midnight candidate to the previous day, so holidays were never skipped (they skipped the day after); affects barStatus stamping + intraday-snapshot aggregator + run-completion publisher on holiday-adjacent days
- [Time-series data integrity] 270-272_BE-BUG-PARTNER: W/M compact merges can no longer create ghost bars — last-2 window heals the prior period, per-bar week/month dedupe displaces all same-period stored bars, staleness gate drops bars older than the newest stored bar, cross-shard straddle sweep in both directions, ac/dv/sc provenance carried to the surviving weekly bar


### Added
- [Partner symbol onboarding] 274-295_SHARED-IMPL-PARTNER: `_source` enrollment-attribution field on `TrackedSymbolV2` + `TRACKED_SYMBOL_V2_FIELDS.SOURCE` — caller-supplied `source` rides the tracked-symbol doc into `partner-symbol-added` payloads
- [Partner symbol onboarding] 274-295_BE-IMPL-PARTNER: `partner-symbol-added` v1 contract extended — `status:'ready'|'failed'`, required-on-failed `failureReason` (`SYMBOL_ADDED_FAILURE_REASONS`: SYMBOL_NOT_FOUND / UNSUPPORTED_TYPE / AMBIGUOUS_MATCH / BACKFILL_FAILED), pass-through `source`; validator enforces status-conditional rules (failed ⇒ known reason + empty intervals; ready ⇒ non-empty + no reason); validator spec (15 tests) + read-only verify script `partner-295-publish-contract.ts`
- [Partner symbol onboarding] 274-295_DOCS-DOCS-PARTNER: Topic #274 docs — Approved PRD, IMPL + TEST blueprint docs, CODE-REVIEW PASS, UAT Complete (QA #302); CONTEXT.md glossary entries (Tracked-Symbols Universe / Symbol Onboarding / Strict Match)
- [Partner symbol onboarding] 274-296_BE-IMPL-PARTNER: Symbol-onboarding service (`strictMatchCandidates` — strict-match rule extracted verbatim from bulkImportSymbolsV2 incl. '1.0000' coercion; `preferUSRegion`; `resolveSymbolOnboarding` → SYMBOL_NOT_FOUND/AMBIGUOUS_MATCH+count/UNSUPPORTED_TYPE+type/`{ok,avFields}` union; `SUPPORTED_SYMBOL_TYPES=['Equity','ETF']`); bulkImport swaps inline filter for shared filter (queue-for-review semantics identical); 17-test spec + read-only verify script `partner-296-symbol-onboarding.ts`
- [Partner symbol onboarding] 274-296_DOCS-DOCS-PARTNER: CODE-REVIEW PASS (3 axes, spec-gap + judo findings fixed in place) + QA #320 + UAT Complete
- [Interpolated Option OHLC Bars] 3-282_SHARED-IMPL-HISTORICAL-OPTIONS: As-traded series reconstructor (buildAsTradedSeries) in shared/options — date-keyed Map<date,{o,h,l,c}>, cumulative sc product newest→oldest, split bar own sc excluded, malformed-sc guard; math for read-time interpolated option OHLC
- [Interpolated Option OHLC Bars] 3-282_DOCS-DOCS-HISTORICAL-OPTIONS: Verify script + guide for as-traded reconstructor (real prod TQQQ 2022 shard read, sc=2 pinned 38.17→76.34, not in run-all) + CODE-REVIEW PASS (1 minor fixed in place) + QA #301 + UAT Complete

- [Time-series data integrity] 270-272_DOCS-PARTNER: Ghost-bar prod verify scripts (mutating 17-check guard + read-only one-bar-per-period census) + guide + CODE-REVIEW PASS (3 axes, all majors fixed — reverse-straddle hole, write ordering, guard cleanup) + QA #319 + UAT Complete
## [2026-11-29]

### Added
- [Interpolated Option OHLC Bars] 3-281_SHARED-IMPL-HISTORICAL-OPTIONS: BSM-Merton pricing util (blackScholesMerton + normalCdf) in shared/options — intrinsic at T<=0, degenerate-input guards, non-negative clamp; math for read-time interpolated option OHLC
- [Interpolated Option OHLC Bars] 3-281_DOCS-DOCS-HISTORICAL-OPTIONS: Verify script + guide for BSM pricing util (compiled-barrel checks, read-only, in run-all) + CODE-REVIEW PASS (3 axes, 2 nits) + QA #289 + UAT Complete
- [Interpolated Option OHLC Bars] 3-266_DOCS-DOCS-HISTORICAL-OPTIONS: Topic docs — Approved PRD (read-time interpolated OHLC), ADR 0003 (supersedes ADR 0001 stored-field design), SHARED+BE blueprint IMPL/TEST docs, glossary updates

## [2026-11-28]

### Fixed
- [Time-series data integrity] 270-271_BE-BUG-PARTNER: W/M merge writers no longer re-apply split adjustments on every compact run — per-doc `appliedSplits` tracking + one-shot surgical application (applyPendingSplitsToStoredBars), marker-evidence migration for pre-tracking docs, sc-marker preservation when merges rewrite the marker-bearing tip bar, backfill seeding + daily-remediator arrayUnion maintenance; stops progressive decay (~362 monthly + ~16 weekly series corrupted)
- [Swing-driven options corpus] 102-267_BE-IMPL-OPTIONS-DATA: Per-contract GCS retry in ts-build worker (withRetries + isTransientGcsError, bounded backoff + jitter, transient-only) — heals socket/5xx/CORRUPT-transient drops in place; residual failures throw after the done report so Cloud Tasks retries the range instead of gapping silently
- [Swing-driven options corpus] 102-194_BE-IMPL-OPTIONS-DATA: Corpus runs now reach a terminal status — worker drain-check on every terminal item write + sweep backstop reconcile that reaps dead items (permanent_failure/run-abandoned, lastReapedAt) on stale runs and finalizes drained ones; verdict derived from item statuses (failed = zero success/skipped), per-run error isolation, pilot persists dispatched set only, dryRun zero-writes; 50 legacy zombie runs flagged by the census script for post-deploy --apply

### Added
- [Time-series data integrity] 270-271_DOCS-DOCS-PARTNER: 3 prod verify scripts + guide (probe VERIFY-271, self-cleaning) + appliedSplits schema/design docs + CODE-REVIEW PASS (2 passes, all majors fixed) + QA #278 + UAT Complete
- [Swing-driven options corpus] 102-267_DOCS-DOCS-OPTIONS-DATA: Prod io-error classifier verify script (21,922 real entries → 100% transient) + CODE-REVIEW PASS (2 passes) + QA #268 + UAT Complete
- [Swing-driven options corpus] 102-194_DOCS-DOCS-OPTIONS-DATA: Verify script + guide (run census DRAINED/STALE-DEAD/LIVE + reconcile --apply) + CODE-REVIEW PASS (3 axes, all majors fixed) + QA #288 + UAT Complete

## [2026-11-04]

### Added
- [Options Corpus Bulk Ingest] 213-229_BE-IMPL-OPTIONS-DATA: Ts-build repair pass — Cloud Logging enumeration of `failedContracts>0` builds, deduped re-enqueue payloads, contract+error triage artifact
- [Options Corpus Bulk Ingest] 213-229_DOCS-DOCS-OPTIONS-DATA: Verify guide + CODE-REVIEW PASS (3 passes) + UAT Complete + Topic AS-BUILT

### Changed
- [Options Corpus Bulk Ingest] 213-229_BE-CHORE-OPTIONS-DATA: `google-auth-library` promoted to direct prod dependency (pre-existing aggregator import resolved transitively)

## [2026-11-03]

### Added
- [IV time series] 158-190_BE-IMPL-OPTIONS-DATA: IV-rank prod verify script + registration
- [IV time series] 158-190_DOCS-DOCS-OPTIONS-DATA: Verify guide + CODE-REVIEW PASS (2 passes) + UAT Complete
- [IV time series] 158-189_DOCS-DOCS-OPTIONS-DATA: partnerIvRankV2 endpoint inventory row
- [IV time series] 158-158_DOCS-DOCS-OPTIONS-DATA: Partner discovery docs for partnerIvMetricsV2 + partnerIvRankV2 — params, envelopes, field semantics, error tables, onboarding checklist
- [IV time series] 158-180_BE-IMPL-OPTIONS-DATA: getIvMetricsV2 consumer endpoint — shared iv-metrics-query seam, request.utils relocation, 12 handler tests + verify smoke
- [IV time series] 158-180_DOCS-DOCS-OPTIONS-DATA: CODE-REVIEW + QA #269 + UAT (lifecycle backfill — task closed unimplemented, reopened and built)
- [Options Corpus Bulk Ingest] 213-227_BE-IMPL-OPTIONS-DATA: Chain sanity flags — put/call/row counts + empty/calls_only/puts_only stamps on seed outcomes + GCS objects; real conditional-write precondition
- [Options Corpus Bulk Ingest] 213-227_BE-IMPL-OPTIONS-DATA: Reconciler re-seeds flagged suspects via forceRefetch; confirmed thin chains logged + retired; shared CorpusObjectRef/corpusItemKey
- [Options Corpus Bulk Ingest] 213-227_BE-IMPL-OPTIONS-DATA: Prod chain-sanity verify script + registration
- [Options Corpus Bulk Ingest] 213-227_DOCS-DOCS-OPTIONS-DATA: Verify guide + CODE-REVIEW PASS (3 passes) + UAT Complete + README/220-guide updates

## [2026-11-01]

### Added
- [Options Corpus Bulk Ingest] 213-225_SHARED-IMPL-OPTIONS-DATA: Pick-endpoint wire types + exported cell-codec symbol pattern
- [Options Corpus Bulk Ingest] 213-225_BE-IMPL-OPTIONS-DATA: partnerOptionsDeltaPicksV1 — grid-validated delta-pick cell doc endpoint + options-delta-picks rules deny
- [Options Corpus Bulk Ingest] 213-225_BE-IMPL-OPTIONS-DATA: Prod pick-endpoint verify script + registration
- [Options Corpus Bulk Ingest] 213-225_DOCS-DOCS-OPTIONS-DATA: Discovery doc live + review/UAT + endpoint inventory + changelog
- [Options Corpus Bulk Ingest] 213-220_BE-IMPL-OPTIONS-DATA: Explicit items manifest for planCorpusRun
- [Options Corpus Bulk Ingest] 213-220_BE-REFACTOR-OPTIONS-DATA: Extract shared queue-liveness predicates from coverage service
- [Options Corpus Bulk Ingest] 213-220_BE-IMPL-OPTIONS-DATA: Standing coverage reconciler — scheduled sweep + gap dispatch (deployed + verified)
- [Options Corpus Bulk Ingest] 213-220_BE-IMPL-OPTIONS-DATA: Prod reconcile verify script + registration
- [Options Corpus Bulk Ingest] 213-220_DOCS-DOCS-OPTIONS-DATA: CODE-REVIEW PASS + UAT Complete — live deployed-run evidence
- [Options Corpus Bulk Ingest] 213-226_BE-IMPL-OPTIONS-DATA: Golden-pick verification — prod-path regen, strict equality gate, classifier + drift-guard tests, registration
- [Options Corpus Bulk Ingest] 213-226_BE-IMPL-OPTIONS-DATA: Regenerate golden baseline from production output + per-date provenance fingerprints
- [Options Corpus Bulk Ingest] 213-226_DOCS-DOCS-OPTIONS-DATA: Verify guide + SPEC/TEST corrections + CODE-REVIEW PASS (2 passes) + UAT Complete

## [2026-10-31]

### Added
- [Options Corpus Bulk Ingest] 213-251_BE-IMPL-OPTIONS-DATA: Prod read-ceiling verify script + registration
- [Options Corpus Bulk Ingest] 213-251_DOCS-DOCS-OPTIONS-DATA: CODE-REVIEW PASS (2 passes) + UAT Complete
- [Options Corpus Bulk Ingest] 213-224_BE-IMPL-OPTIONS-DATA: Wire seed success to enqueue single-date pick materialization
- [Options Corpus Bulk Ingest] 213-224_DOCS-DOCS-OPTIONS-DATA: CODE-REVIEW PASS (2 passes) + UAT Complete — live prod E2E

### Changed
- [Options Corpus Bulk Ingest] 213-251_SHARED-DOCS-OPTIONS-DATA: Document read-ceiling truncation in availability types
- [Options Corpus Bulk Ingest] 213-251_BE-IMPL-OPTIONS-DATA: Bound availability scans with a shared 25k scanned-doc ceiling
- [Options Corpus Bulk Ingest] 213-251_BE-IMPL-OPTIONS-DATA: Availability ceiling tests — stream fake, cancellation, shared budget

### Fixed
- [Options Corpus Bulk Ingest] 213-214_BE-BUG-OPTIONS-DATA: Record build coverage on ts-build lease so producers skip only covered dates (PRD 10a — post-range starvation)

## [2026-10-30]

### Added
- [Options Corpus Bulk Ingest] 213-243_SHARED-IMPL-OPTIONS-DATA: Contract-availability endpoint contract types — filters, response envelope (contracts + corpusDates + truncated flag, 2000 cap), error alias
- [Options Corpus Bulk Ingest] 213-243_BE-IMPL-OPTIONS-DATA: parseContractAvailabilityQuery + parseOptionalDateList/parseOptionType — strict reject incl. overridden params, expirations list override
- [Options Corpus Bulk Ingest] 213-243_BE-REFACTOR-OPTIONS-DATA: V2 parseOptionalType deduped onto canonical parseOptionType; type-boundary tests added
- [Options Corpus Bulk Ingest] 213-243_DOCS-OPTIONS-DATA: PRD/IMPL/TEST/CODE-REVIEW/UAT docs for task 243
- [Options Corpus Bulk Ingest] 213-244_CONFIG-OPTIONS-DATA: ts-contracts composite indexes (type+firstObserved, type+strike) for typed availability range queries
- [Options Corpus Bulk Ingest] 213-244_SHARED-IMPL-OPTIONS-DATA: Correct canonical corpus prefix (historical-options/v1) in contract-availability types doc
- [Options Corpus Bulk Ingest] 213-244_BE-IMPL-OPTIONS-DATA: Availability data services — primary-range precedence + post-filters + chunked expirations `in` + strikeStep cent grid + response-ordered paging (early-exit at cap+1) + deterministic sort/2,000 cap/truncated; CorpusDatesService strict YYYY-MM-DD listing under historical-options/v1/{SYMBOL}/
- [Options Corpus Bulk Ingest] 213-244_BE-IMPL-OPTIONS-DATA: Unit tests — immutable fake Firestore (orderBy/limit/cursor metadata) + structural fake bucket; 28 tests
- [Options Corpus Bulk Ingest] 213-244_BE-IMPL-OPTIONS-DATA: Prod verify script — read-only 15-assert run on real Firestore/GCS incl. new index paths; registered in README + run-all
- [Options Corpus Bulk Ingest] 213-244_DOCS-DOCS-OPTIONS-DATA: CODE-REVIEW PASS (2 passes) + UAT Complete
- [Options Corpus Bulk Ingest] 213-245_BE-IMPL-OPTIONS-DATA: partnerContractAvailabilityV1 partner endpoint — GET contract availability (contracts + corpusDates), V2 auth/envelope, 404 OPTIONS_NOT_ENABLED gate, concurrent Firestore+GCS fetch
- [Options Corpus Bulk Ingest] 213-245_BE-IMPL-OPTIONS-DATA: expirations per-request cap (MAX_EXPIRATIONS_LIST = 30, one `in` chunk) — unbounded lists would fan out into arbitrary parallel Firestore queries; range params are the escape hatch
- [Options Corpus Bulk Ingest] 213-245_BE-IMPL-OPTIONS-DATA: Unit tests — handler suite (405/401/403/404/400/envelope/strip/500s via injectable deps) + cap boundary; 20+1 tests
- [Options Corpus Bulk Ingest] 213-245_DOCS-DOCS-OPTIONS-DATA: CODE-REVIEW PASS (3 axes + re-review) + UAT Complete + IMPL/TEST cap amendments
- [Ops SMS Alerts] 198-209_BE-IMPL-OPS: POST calendar gate + shared validated retry-target resolver — scheduled A/B/C passes skip closed days; C resolves newest valid ≤today trading-day target
- [Ops SMS Alerts] 198-209_BE-IMPL-OPS: POST B/C PDR watchdogs (19:15 + 05:15 PT Mon–Fri) — empty-retry no_jobs, per-sequence health docs, closed-day + closed-today gates, calendar fail-open
- [Ops SMS Alerts] 198-209_BE-IMPL-OPS: B/C watchdog + calendar-gate unit tests (29 focused; full suite 1050)
- [Ops SMS Alerts] 198-209_DOCS-DOCS-OPS: Mutating prod verify (13 checks) + code review PASS (2 passes) + UAT Complete + monitoring-doc TTL sync

### Fixed
- [Ops SMS Alerts] 198-209_BE-BUG-OPS: Run-doc TTL 48h→96h — Friday retry docs now survive weekends/holiday Mondays to the next trading-day C pass (Bug #248)

## [2026-10-31]

### Added
- [Options Corpus Bulk Ingest] 213-246_BE-IMPL-OPTIONS-DATA: Deployed-endpoint verify script for partnerContractAvailabilityV1 — read-only HTTPS checks (401/405/envelope/entry fields/corpusDates ordering/narrowing/index-backed primaries/400/404/403), 3 token sources, clean no-creds skip, Cloud-Run-vs-app 403 disambiguation, Windows socket-teardown fix; registered in README + run-all
- [Options Corpus Bulk Ingest] 213-246_DOCS-DOCS-OPTIONS-DATA: CODE-REVIEW PASS (2 passes) + UAT Complete — live run vs deployed endpoint 30 PASS / 1 SKIP; deploy-partner-endpoint.md Gotcha #7 (gcloud --update-secrets crash) + dual-URL aud guidance + endpoint table row
- [Ops SMS Alerts] 198-210_BE-IMPL-OPS: Watchdogs emit canonical exception events — intraday + POST A/B/C hard-down conditions (run_missing/pdr_missing/orchestrator_no_start) via shared emitWatchdogException (compose → claim → emit, fail-safe); opsAlertKey single-source builders; POST scheduled-window text; intraday calendar fail-open; B/C no_jobs stays silent
- [Ops SMS Alerts] 198-210_BE-IMPL-OPS: Watchdog exception + helper + composer tests — condition classification, send-once suppression, claim-fail-closed, scheduled-window/budget/ASCII, uncovered-year weekend skip (101 focused; full suite 1097)
- [Ops SMS Alerts] 198-210_BE-IMPL-OPS: Mutating prod verify — real exception events end-to-end (audit/claim/stamp/no-fabrication/send-once re-run), pre-clean + allSettled cleanup; registered in README, excluded from run-all; 209 script aligned (key builder + pre-clean + enum)
- [Ops SMS Alerts] 198-210_DOCS-DOCS-OPS: CODE-REVIEW PASS (2 three-axis passes) + UAT Complete — prod verify run all checks green

## [2026-10-29]

### Added
- [Ops SMS Alerts] 198-208_BE-IMPL-OPS: POST-A last-interval signoff — emitPostASignoff reconstructs sibling DAILY/WEEKLY/MONTHLY runIds, requires all 3 messageSent, claims signoff:post:{date}:A, emits composePostSignoff on fast + reconcile paths; LIVE/sequence-A/POST runId gate (MANUAL passes emit nothing); reconcile now records permanentFailureSymbols
- [Ops SMS Alerts] 198-208_BE-IMPL-OPS: POST-A signoff unit tests — 28 tests covering sibling gate, claim ordering, MANUAL/B/C/spoofed-doc-field identity gates, failure isolation, both completion paths
- [Ops SMS Alerts] 198-208_DOCS-DOCS-OPS: Mutating prod verify (18 checks incl. MANUAL gate) + code review PASS (2 passes) + UAT Complete
- [Options Corpus Bulk Ingest] 213-223_BE-IMPL-OPTIONS-DATA: Materialization fanout — per-symbol corpus walk → pick → merge (380 cell docs/symbol); ops trigger enqueues per enabled symbol; GCS-only, idempotent
- [Options Corpus Bulk Ingest] 213-223_BE-IMPL-OPTIONS-DATA: Mutating prod verify — real QQQ materialization (380 docs / 78,660 entries) + zero-write re-run
- [Options Corpus Bulk Ingest] 213-223_DOCS-DOCS-OPTIONS-DATA: CODE-REVIEW PASS (2 passes) + UAT Complete

## [2026-10-28]

### Added
- [Ops SMS Alerts] 198-206_BE-IMPL-OPS: send-once guard — transactional ops-alert-claims/{alertKey} authority + optional opsSms.claimed run-doc stamp; fail-closed, never emits twice under redelivery/concurrency
- [Ops SMS Alerts] 198-206_DOCS-DOCS-OPS: mutating verify script (claim/concurrent/fabrication/non-veto checks) + code review + UAT docs (all PASS)
- [Options Corpus Bulk Ingest] 213-221_SHARED-IMPL-OPTIONS-DATA: DayPick optional fields — quote/close omitted when unobserved, never fabricated
- [Options Corpus Bulk Ingest] 213-221_BE-IMPL-OPTIONS-DATA: Picker core — pickCellsForDate + noChainPickEntries, deterministic ties, oracle-verified
- [Options Corpus Bulk Ingest] 213-221_BE-IMPL-OPTIONS-DATA: Prod verify script — oracle cross-check on real GCS chains + report-only golden diff
- [Options Corpus Bulk Ingest] 213-221_DOCS-DOCS-OPTIONS-DATA: SPEC omission semantics + code review PASS + UAT Complete
- [Ops SMS Alerts] 198-207_BE-IMPL-OPS: Intraday tick signoff — emitIntradayTickSignoff gated on 0800/1000/1200, claim-then-emit after PDR publish on fast + reconcile paths; reconcile now records permanentFailureSymbols
- [Ops SMS Alerts] 198-207_BE-IMPL-OPS: Intraday signoff unit tests — 23 tests covering tick gating, claim ordering, failure isolation, race suppression
- [Ops SMS Alerts] 198-207_DOCS-DOCS-OPS: Mutating prod verify (18 checks) + code review PASS + UAT Complete
- [Options Corpus Bulk Ingest] 213-222_BE-IMPL-OPTIONS-DATA: Cell doc writer — mergeDayEntries, pick-immutable/miss-repairable merge, idempotent re-runs
- [Options Corpus Bulk Ingest] 213-222_BE-IMPL-OPTIONS-DATA: Mutating prod verify — merge decision table on real Firestore (ZZTEST probe, self-cleaning)
- [Options Corpus Bulk Ingest] 213-222_DOCS-DOCS-OPTIONS-DATA: CODE-REVIEW PASS (2 passes) + UAT Complete

## [2026-10-26]

### Added
- [Options Corpus Bulk Ingest] 213-219_SHARED-IMPL-OPTIONS-DATA: Delta-pick grid + cellId codec + pick-doc contract types — PICK_GRID (19 deltas x 10 DTEs x put/call = 380 cells), DayPick/DayMiss/CellYearDoc wire contract, hyphen-safe codec, entry/repair guards
- [Options Corpus Bulk Ingest] 213-219_BE-IMPL-OPTIONS-DATA: Prod verify script — 380-cell grid + cellId round-trip across the real optionsEnabled universe (130 symbols / 49,400 ids)
- [Options Corpus Bulk Ingest] 213-219_DOCS-DOCS-OPTIONS-DATA: Topic 213 docs — PRD, SPEC consumer contract, IMPL/TEST plans, code review + UAT (both PASS); thread renamed to "Full-Date Corpus Backfill (2026)" — actual scope

## [2026-10-25]

### Added
- [Ops SMS Alerts] 198-200_DOCS-DOCS-OPS: PRD — pipeline SMS refresh (4 signoffs/day + hard-down exceptions, verbose readable texts)
- [Ops SMS Alerts] 198-201_DOCS-DOCS-OPS: IMPL + TEST plans — ops-alerts composition seam, Twilio dedicated-sender decision, test matrix
- [Ops SMS Alerts] 198-203_DOCS-DOCS-OPS: CONTEXT.md glossary — Signoff Text, Hard-Down Exception, Canonical Alert Event
- [Ops SMS Alerts] 198-203_DOCS-DOCS-OPS: code review + UAT docs for delivery spike (PASS; inventory verified, SMS fixed-format confirmed)
- [Ops SMS Alerts] 198-204_BE-IMPL-OPS: `ops.alert` canonical alert event + `emitOpsAlert` fail-safe emitter — greppable log line (complete smsText, `key=`, `ctx=`) + dedupe audit doc at `ops-alerts/{alertKey}`; never throws
- [Ops SMS Alerts] 198-204_DOCS-DOCS-OPS: prod verify script (write/read/overwrite/delete) + code review + UAT docs (both PASS)
- [Ops SMS Alerts] 198-205_BE-IMPL-OPS: ops-alert composer — pure signoff/exception SMS formatters (counts-only failures, <= ~300 chars, GSM-7-safe ASCII, graceful on missing fields)
- [Ops SMS Alerts] 198-205_DOCS-DOCS-OPS: read-only verify script printing all composed texts + code review + UAT docs (both PASS)

## [2026-10-22]

### Changed
- [Savant Design System] 1024-1205_SHARED-IMPL-DESIGN-SYSTEM: vendored savant-ds tokens synced to the 47-token literal contract (was stale-committed on the pre-#1204 mat-sys-mirror contract); styles.scss bridge comment corrected — --ds-* are literals, bridge serves mixin reads only

## [2026-10-18]

### Added
- [Savant Design System] 1024-1042_FE-IMPL-DESIGN-SYSTEM: vendored savant-ds consumption — vendor/savant-ds committed + file:vendor dep (App Hosting can't see sibling paths), includePaths entry, @use 'tokens' global emit + --mat-sys-* bridge (prebuilt theme emits none), bz-no-results on ds.state-block, sync:ds refresh script

## [2026-09-28]

### Added
- [Swing-driven options corpus platform] 102-156_BE-IMPL-OPTIONS-DATA: listItemsForSymbol — per-symbol corpus run items query
- [Swing-driven options corpus platform] 102-156_BE-IMPL-OPTIONS-DATA: Corpus coverage report service — live plan/GCS diff + run-item fold per symbol/date
- [Swing-driven options corpus platform] 102-156_BE-IMPL-OPTIONS-DATA: getHistoricalOptionsCorpusCoverage admin endpoint (x-admin-secret gated, zero writes)
- [Swing-driven options corpus platform] 102-156_BE-IMPL-OPTIONS-DATA: Corpus coverage verify script (read-only prod check)
- [Swing-driven options corpus platform] 102-156_DOCS-OPTIONS-DATA: Code review + UAT for corpus coverage report
- [Swing-driven options corpus platform] 102-156_DOCS-OPTIONS-DATA: CHANGELOG entry for corpus coverage report

## [2026-09-27]

### Added
- [IV time series] 158-189_BE-IMPL-OPTIONS-DATA: partnerIvRankV2 screener endpoint — iv-rank-latest collection scan; sort=/dir=/minN= over ivRank|ivPct|ivN windows; service-account gated
- [IV time series] 158-188_BE-IMPL-OPTIONS-DATA: Seed-worker rank-pass hook + disable cleanup — rank pass after metrics on every confirmed-present date; iv-rank-latest delete on optionsEnabled true→false; mid-flight disable re-check
- [IV time series] 158-186_BE-IMPL-OPTIONS-DATA: IV rank/percentile pure computers — calendar-day windows over IV30 rows, rank-in-range + iv≤cur percentile + sample count
- [IV time series] 158-187_BE-IMPL-OPTIONS-DATA: RankBuildService + iv-rank-latest repository — second-order rank pass, day-entry merge write, latest-doc regress guard
- [IV time series] 158-185_SHARED-IMPL-OPTIONS-DATA: IV rank field contract — ivRank/ivPct/ivN per 30/60/180/360d windows + iv-rank-latest doc type; flows through partnerIvMetricsV2 metrics=
- [Swing-driven options corpus platform] 102-181_BE-IMPL-OPTIONS-DATA: Range ts-build tasks + per-symbol lease + continuation (checkpoint)
- [Swing-driven options corpus platform] 102-181_BE-IMPL-OPTIONS-DATA: Enforce 2019-01-01 corpus floor everywhere (checkpoint)
- [Swing-driven options corpus platform] 102-181_BE-IMPL-OPTIONS-DATA: Gate options partner endpoints on optionsEnabled (checkpoint)
- [Swing-driven options corpus platform] 102-181_BE-IMPL-OPTIONS-DATA: Batch options-index upserts by expiration/strike (checkpoint)
- [Swing-driven options corpus platform] 102-181_BE-IMPL-OPTIONS-DATA: ETF fallback in partnerCompanyOverview (checkpoint)
- [Swing-driven options corpus platform] 102-181_DOCS-OPTIONS-DATA: Canonical docs + runbooks (checkpoint)

### Changed
- [Swing-driven options corpus platform] 102-181_SHARED-CHORE-OPTIONS-DATA: Re-scope ALLOWED_SYMBOLS doc + corpus bucket helpers (checkpoint)
- [Swing-driven options corpus platform] 102-181_BE-CHORE-OPTIONS-DATA: Diagnostics scripts (checkpoint)

## [2026-09-26]

### Added
- [IV Time Series] 158-173_BE-IMPL-OPTIONS-DATA: IV metrics prod verify script — computeForDate → read-back → deployed endpoint range/point/filter/401/404/OPTIONS_NOT_ENABLED checks; 12/12 green in prod
- [IV Time Series] 158-172_BE-IMPL-OPTIONS-DATA: partnerIvMetricsV2 read endpoint — year-sharded symbol-metrics range reads, metrics= whitelist filter, 404/OPTIONS_NOT_ENABLED gates, 10y span cap
- [IV Time Series] 158-172_DOCS-OPTIONS-DATA: Code review (2 rounds, PASS) + UAT for the endpoint
- [IV Time Series] 158-171_BE-IMPL-OPTIONS-DATA: Seed-worker metric compute hook — `metrics` seam on SeedWorkerDependencies runs computeForDate on every confirmed-present path (fresh write, 412 alreadyExists, gcs-hit, already-recorded) with warn-swallow + outcome logging; pre-floor (pre-2019) date gate
- [IV Time Series] 158-171_DOCS-OPTIONS-DATA: Code review (3 rounds, PASS) + UAT for the seed-worker hook
- [IV Time Series] 158-170_BE-IMPL-OPTIONS-DATA: Symbol-metrics repository + computeForDate — year-shard upsert via mergeFields (per-date replace, sibling-safe), MetricBuildService pipeline (corpus → close → registry → write), DailyAdjustedReader.readDate single-shard lookup, faithful deep-merge + mergeFields test fake, mutating prod verify script
- [IV Time Series] 158-170_DOCS-OPTIONS-DATA: Code review (4 rounds, PASS) + UAT for the repository + computeForDate task
- [IV Time Series] 158-169_BE-IMPL-OPTIONS-DATA: IV30 metric computer + registry — pure OTM-side strike bracketing + total-variance interpolation to the 30d tenor with nearest fallback; MetricComputer contract + METRIC_REGISTRY; read-only prod verify script
- [IV Time Series] 158-169_SHARED-IMPL-OPTIONS-DATA: Deduped TimestampLike (canonical shared/firestore import); iv30Contracts docstring clarified to contributing-expiration depth signal
- [IV Time Series] 158-169_DOCS-OPTIONS-DATA: Code review (4 rounds, PASS) + UAT + verify guide for the IV30 computer task; Thread-163 IV-rank PRD
- [IV Time Series] 158-168_SHARED-IMPL-OPTIONS-DATA: Symbol-metrics contract types + field registry — SymbolMetricDayEntry/YearDoc/IvMetricsRow/TimestampLike, SYMBOL_METRIC_FIELDS whitelist, year-shard path constants; unit tests + verify script registered in run-all
- [IV Time Series] 158-168_DOCS-OPTIONS-DATA: Thread-159 docs — PRD, IMPL/TEST pairs (BE+SHARED), code review, UAT; CONTEXT.md glossary (Symbol IV Series, IV30)
- [Swing-Driven Options Corpus] 102-155_BE-IMPL-OPTIONS-DATA: Pivot-source corpus backfill — triggerHistoricalOptionsPilot dateSource:'pivots' plans per-symbol dates from swing docs, per-symbol report, chunked diff+dispatch, kind-stamped seeds
- [Swing-Driven Options Corpus] 102-155_DOCS-OPTIONS-DATA: Code review doc + pivot backfill verify guide
- [Swing-Driven Options Corpus] 102-154_BE-IMPL-OPTIONS-DATA: Coverage-aware corpus reconcile — seed only missing pivot dates (kind-stamped), delete superseded interim GCS snapshots, scheduled sweepHistoricalOptionsCorpus (9PM PT) reconciles enabled set
- [Swing-Driven Options Corpus] 102-154_DOCS-OPTIONS-DATA: Code review doc + corpus sweep verify guide
- [Swing-Driven Options Corpus] 102-153_BE-IMPL-OPTIONS-DATA: Pivot-seed fanout on optionsEnabled false→true + swing regeneration — Stage-1 seed tasks per pivot date via options_corpus_runs, warn-not-fail on all three hook seams, chunked dispatch/batch writes
- [Swing-Driven Options Corpus] 102-153_DOCS-OPTIONS-DATA: Code review doc + enable-seed-fanout verify guide

### Changed
- [Swing-Driven Options Corpus] 102-161_BE-IMPL-OPTIONS-DATA: Dates-only corpus swing doc + single dev2 config — SwingSetDoc stores pivotDates/currentExtreme (not pivot objects), one doc per symbol under CORPUS_ZIGZAG_CONFIG, planner reads it directly
- [Swing-Driven Options Corpus] 102-161_DOCS-OPTIONS-DATA: Slim-shape decision doc + backfill runbook; superseded notices on obsolete swing-set platform docs

### Removed
- [Swing-Driven Options Corpus] 102-161_BE-IMPL-OPTIONS-DATA: partnerSwingSetsV2 + CANONICAL_ZIGZAG_CONFIGS (ST keeps client-side zigzag; SA swing docs are corpus-internal)

### Added
- [Swing-Driven Options Corpus] 102-152_BE-IMPL-OPTIONS-DATA: Extract testable ts-build task core — handler seam (handleTsBuildTask) over injected deps so the Cloud Tasks path is unit-testable
- [Swing-Driven Options Corpus] 102-152_DOCS-OPTIONS-DATA: Add code review doc and changelog for task 152

## [2026-09-25]

### Added
- [Swing-Driven Options Corpus] 102-151_BE-IMPL-OPTIONS-DATA: Add swing-doc pivot planner (deduped confirmed + interim work items from 4 canonical swing docs)
- [Swing-Driven Options Corpus] 102-150_BE-IMPL-OPTIONS-DATA: Lift CorpusSymbol restriction + optionsEnabled gate on every corpus ingest entry point (seed/ts-build/nightly/pilot; gated items terminate 'skipped'; live enabled-set listing)
- [Swing-Driven Options Corpus] 102-144_FE-IMPL-OPTIONS-DATA: Wire Options Enabled checkbox to setOptionsEnabledV2 (optionable-gated, confirm dialog, store patch on success, revert + snackbar on error)
- [Swing-Driven Options Corpus] 102-144_DOCS-OPTIONS-DATA: Add code review doc for task 144
- [Swing-Driven Options Corpus] 102-142_BE-IMPL-OPTIONS-DATA: Add optionable/optionsEnabled filters to symbol list endpoints (in-memory sort under flag filters; no composite index)
- [Swing-Driven Options Corpus] 102-148_BE-IMPL-OPTIONS-DATA: Add post-deploy smoke script for swing-set platform (OIDC + admin-secret, read-only)
- [Swing-Driven Options Corpus] 102-141_BE-IMPL-OPTIONS-DATA: Add batch-enable admin script routing through the governed set-options-enabled core
- [Swing-Driven Options Corpus] 102-141_DOCS-OPTIONS-DATA: Add admin scripts README and code review doc
- [Swing-Driven Options Corpus] 102-140_BE-IMPL-OPTIONS-DATA: Add setOptionsEnabledV2 guarded curation callable + audit history and swing-set enqueue
- [Swing-Driven Options Corpus] 102-140_DOCS-OPTIONS-DATA: Add callable verification guide and code review doc

## [2026-09-24]

### Fixed
- [Repo & Deploy Hygiene] 118-119_CONFIG-CONFIG-OPS: Reconcile firestore.indexes.json with prod ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â file now tracks all 78 deployed indexes in CLI-export format
- [Repo & Deploy Hygiene] 118-119_TESTS-BUG-OPS: Fix relative path depth in contract-summary-aggregator test (pre-existing failure)

### Added
- [Repo & Deploy Hygiene] 118-119_BE-IMPL-OPS: Add ops-119-firestore-indexes drift verification script
- [Repo & Deploy Hygiene] 118-119_DOCS-DOCS-OPS: Index management guide, drift-check guide, code review doc, README updates

## [2026-09-23]

### Added
- [Swing-Driven Options Corpus] 102-122_SHARED-IMPL-OPTIONS-DATA: Port ZigZag engine into shared/zigzag
- [Swing-Driven Options Corpus] 102-122_SHARED-DOCS-OPTIONS-DATA: Add zigzag engine verification script and guide
- [Swing-Driven Options Corpus] 102-122_DOCS-OPTIONS-DATA: Add Topic 102 planning docs and terminology
- [Swing-Driven Options Corpus] 102-123_SHARED-IMPL-OPTIONS-DATA: Add swing-set types, paramsId, and canonical configs
- [Swing-Driven Options Corpus] 102-123_SHARED-DOCS-OPTIONS-DATA: Add swing-set types verification script and guide
- [Swing-Driven Options Corpus] 102-123_DOCS-OPTIONS-DATA: Add code review doc and changelog for task 123
- [Swing-Driven Options Corpus] 102-124_BE-IMPL-OPTIONS-DATA: Add swing-set data layer (repository + daily-adjusted reader)
- [Swing-Driven Options Corpus] 102-124_BE-DOCS-OPTIONS-DATA: Add data-layer verification script and guide
- [Swing-Driven Options Corpus] 102-124_DOCS-OPTIONS-DATA: Add code review doc and changelog for task 124
- [Swing-Driven Options Corpus] 102-125_BE-IMPL-OPTIONS-DATA: Add SwingSetGenerationService
- [Swing-Driven Options Corpus] 102-125_BE-DOCS-OPTIONS-DATA: Add generation verification script and guide
- [Swing-Driven Options Corpus] 102-125_DOCS-OPTIONS-DATA: Add code review doc and changelog for task 125
- [Swing-Driven Options Corpus] 102-126_BE-IMPL-OPTIONS-DATA: Add generateSwingSetsTask + optionsEnabled trigger
- [Swing-Driven Options Corpus] 102-126_BE-DOCS-OPTIONS-DATA: Add task-handler verification script and guide
- [Swing-Driven Options Corpus] 102-126_DOCS-OPTIONS-DATA: Add code review doc and changelog for task 126
- [Swing-Driven Options Corpus] 102-127_BE-IMPL-OPTIONS-DATA: Add sweepSwingSets scheduler + backfillSwingSets
- [Swing-Driven Options Corpus] 102-127_BE-DOCS-OPTIONS-DATA: Add sweep verification script and guide
- [Swing-Driven Options Corpus] 102-127_DOCS-OPTIONS-DATA: Add code review doc and changelog for task 127
- [Swing-Driven Options Corpus] 102-128_BE-IMPL-OPTIONS-DATA: Add partnerSwingSetsV2 partner endpoint
- [Swing-Driven Options Corpus] 102-128_BE-DOCS-OPTIONS-DATA: Add endpoint verify script + register partnerSwingSetsV2 in partner docs
- [Swing-Driven Options Corpus] 102-128_DOCS-OPTIONS-DATA: Add code review doc and changelog for task 128
- [Swing-Driven Options Corpus] 102-138_BE-IMPL-OPTIONS-DATA: Add OptionableProbeService + refactor backfill-optionable onto it
- [Swing-Driven Options Corpus] 102-138_DOCS-OPTIONS-DATA: Add code review doc, IMPL/TEST plans, verify script guide + changelog for task 138
- [Swing-Driven Options Corpus] 102-139_BE-IMPL-OPTIONS-DATA: Add ingestion flag defaults (saveTrackedSymbol) + onSymbolReady probe trigger
- [Swing-Driven Options Corpus] 102-139_DOCS-OPTIONS-DATA: Add code review doc and changelog for task 139
- [Add Company Overview Data to Symbol Manager] 88-97_BE-IMPL-SYMBOL-MANAGER: Add numeric marketCap/beta to companyInfo write-back
- [Add Company Overview Data to Symbol Manager] 88-97_BE-DOCS-SYMBOL-MANAGER: Add verification script and guide for companyInfo write-back
- [Add Company Overview Data to Symbol Manager] 88-97_DOCS-SYMBOL-MANAGER: Add code review doc and changelog for task 97
- [Add Company Overview Data to Symbol Manager] 88-98_BE-IMPL-SYMBOL-MANAGER: Add sortBy whitelist + composite indexes for listSymbolsV2
- [Add Company Overview Data to Symbol Manager] 88-98_BE-DOCS-SYMBOL-MANAGER: Add verification script and guide for sortable fields
- [Add Company Overview Data to Symbol Manager] 88-98_DOCS-SYMBOL-MANAGER: Add code review doc and changelog for task 98
- [Add Company Overview Data to Symbol Manager] 88-99_BE-IMPL-SYMBOL-MANAGER: Add companyInfo diff + backfill script (marketCap/beta onto tracked-symbols)
- [Add Company Overview Data to Symbol Manager] 88-99_BE-DOCS-SYMBOL-MANAGER: Add backfill verification guide
- [Add Company Overview Data to Symbol Manager] 88-99_DOCS-SYMBOL-MANAGER: Add code review doc and changelog for task 99
- [Add Company Overview Data to Symbol Manager] 88-100_FE-IMPL-SYMBOL-MANAGER: Add Sector/Industry/Market Cap/Beta columns to V2 table; drop region/timezone/currency/matchScore
- [Add Company Overview Data to Symbol Manager] 88-100_DOCS-SYMBOL-MANAGER: Add code review doc and changelog for task 100
- [Add Company Overview Data to Symbol Manager] 88-101_FE-IMPL-SYMBOL-MANAGER: Add multi-level client-side sort, fetch-cap guard, Optionable/Options Enabled columns, optionable probe backfill
- [Add Company Overview Data to Symbol Manager] 88-101_DOCS-SYMBOL-MANAGER: Add code review doc and changelog for task 101

## [2026-09-20]

### Added
- [Add Company Overview Data to Symbol Manager] 88-88_DOCS-SYMBOL-MANAGER: Add Topic 88 PRD, ADR 0001, and BE/FE impl + test plans (checkpoint)

## [2026-09-09]

### Added
- [Intraday Run Reliability] 63-68_DOCS-AV-ENDPOINTS: Add PRD, implementation plans, test plans, and code review for intraday run reliability
- [Intraday Run Reliability] 63-69_SHARED-IMPL-AV-ENDPOINTS: Implement MarketCalendarService
- [Intraday Run Reliability] 63-69_DOCS-AV-ENDPOINTS: Add code review doc for Task #69
- [Intraday Run Reliability] 63-70_DOCS-AV-ENDPOINTS: Add code review doc for Task #70
- [Intraday Run Reliability] 63-71_BE-IMPL-AV-ENDPOINTS: Add FAILED to PartnerRunStatus enum
- [Intraday Run Reliability] 63-71_DOCS-AV-ENDPOINTS: Add code review doc for Task #71
- [Intraday Run Reliability] 63-72_BE-IMPL-AV-ENDPOINTS: Add calendar gate to intraday scheduler
- [Intraday Run Reliability] 63-72_DOCS-AV-ENDPOINTS: Add code review doc for Task #72
- [Intraday Run Reliability] 63-73_BE-IMPL-AV-ENDPOINTS: Add self-healing for stale intraday runs
- [Intraday Run Reliability] 63-73_DOCS-AV-ENDPOINTS: Add code review doc for Task #73
- [Intraday Run Reliability] 63-75_BE-IMPL-AV-ENDPOINTS: Add integration tests for intraday scheduler + self-healing
- [Intraday Run Reliability] 63-75_DOCS-AV-ENDPOINTS: Add code review doc for Task #75
- [Intraday Run Reliability] 63-74_BE-IMPL-AV-ENDPOINTS: Add intraday PDR delivery watchdog
- [Intraday Run Reliability] 63-74_DOCS-AV-ENDPOINTS: Add code review doc for Task #74
- [Intraday Run Reliability] 63-76_BE-IMPL-AV-ENDPOINTS: Update watchdog test describe block to reference Task #76
- [Intraday Run Reliability] 63-76_DOCS-AV-ENDPOINTS: Add code review doc for Task #76

### Changed
- [Intraday Run Reliability] 63-68_SHARED-CHORE-AV-ENDPOINTS: Move market-holidays.data.ts to common/market-calendar/

## [2026-08-22]

### Added
- [AV SA Earnings Endpoints] 33-38_SHARED-IMPL-AV-SA-EARNINGS-ENDPOINTS: Add SavantApiEndpoint enum and earnings response types
- [AV SA Earnings Endpoints] 33-38_BE-IMPL-AV-SA-EARNINGS-ENDPOINTS: Add unit tests for SavantApiEndpoint enum and earnings types
- [AV SA Earnings Endpoints] 33-38_BE-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add verification scripts and guides for earnings types
- [AV SA Earnings Endpoints] 33-38_DOCS-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add code review doc for Task #38
- [AV SA Earnings Endpoints] 33-39_SHARED-CONFIG-AV-SA-EARNINGS-ENDPOINTS: Update earnings endpoint configs and implemented set
- [AV SA Earnings Endpoints] 33-39_BE-TEST-AV-SA-EARNINGS-ENDPOINTS: Add config tests for earnings endpoints
- [AV SA Earnings Endpoints] 33-39_BE-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add verification script and guide for config changes
- [AV SA Earnings Endpoints] 33-39_DOCS-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add code review doc for Task #39
- [AV SA Earnings Endpoints] 33-40_BE-IMPL-AV-SA-EARNINGS-ENDPOINTS: Add hand-rolled CSV parser utility for AV EARNINGS_CALENDAR
- [AV SA Earnings Endpoints] 33-40_BE-TEST-AV-SA-EARNINGS-ENDPOINTS: Add unit tests for CSV parser utility
- [AV SA Earnings Endpoints] 33-40_BE-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add verification script and guide for CSV parser
- [AV SA Earnings Endpoints] 33-40_DOCS-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add code review doc for Task #40
- [AV SA Earnings Endpoints] 33-41_BE-IMPL-AV-SA-EARNINGS-ENDPOINTS: Add AvEarningsHandler and fix AvReportTime type
- [AV SA Earnings Endpoints] 33-41_BE-TEST-AV-SA-EARNINGS-ENDPOINTS: Add unit tests for AvEarningsHandler
- [AV SA Earnings Endpoints] 33-41_BE-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add verification script and guide for AvEarningsHandler
- [AV SA Earnings Endpoints] 33-41_DOCS-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add code review doc for Task #41
- [AV SA Earnings Endpoints] 33-42_BE-IMPL-AV-SA-EARNINGS-ENDPOINTS: Add AvEarningsEstimatesHandler and fix horizon type
- [AV SA Earnings Endpoints] 33-42_BE-TEST-AV-SA-EARNINGS-ENDPOINTS: Add unit tests for AvEarningsEstimatesHandler
- [AV SA Earnings Endpoints] 33-42_BE-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add verification script and guide for AvEarningsEstimatesHandler
- [AV SA Earnings Endpoints] 33-42_DOCS-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add code review doc for Task #42
- [AV SA Earnings Endpoints] 33-43_BE-IMPL-AV-SA-EARNINGS-ENDPOINTS: Add AvEarningsCalendarHandler for CSV-based global earnings calendar
- [AV SA Earnings Endpoints] 33-43_BE-TEST-AV-SA-EARNINGS-ENDPOINTS: Add unit tests for AvEarningsCalendarHandler
- [AV SA Earnings Endpoints] 33-43_BE-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add verification script and guide for AvEarningsCalendarHandler
- [AV SA Earnings Endpoints] 33-43_DOCS-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add code review doc for Task #43
- [AV SA Earnings Endpoints] 33-44_BE-IMPL-AV-SA-EARNINGS-ENDPOINTS: Register earnings handlers in factory + fix refresh manager for global endpoints
- [AV SA Earnings Endpoints] 33-44_BE-TEST-AV-SA-EARNINGS-ENDPOINTS: Add unit tests for factory registration and isGlobalEndpoint helper
- [AV SA Earnings Endpoints] 33-44_BE-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add verification script and guide for factory registration + refresh manager fix
- [AV SA Earnings Endpoints] 33-44_DOCS-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add code review doc for Task #44
- [AV SA Earnings Endpoints] 33-44_FE-IMPL-AV-SA-EARNINGS-ENDPOINTS: Add AV earnings endpoint support to SA Data Maintainer page
- [AV SA Earnings Endpoints] 33-44_FE-TEST-AV-SA-EARNINGS-ENDPOINTS: Add Karma/Jasmine tests for earnings endpoint frontend support
- [AV SA Earnings Endpoints] 33-44_DOCS-DOCS-AV-SA-EARNINGS-ENDPOINTS: Add code review doc for frontend earnings endpoint support

### Changed
- [PT PDR Rate Limit Fixes] 47-51_BE-REFACTOR-AV-ENDPOINTS: Migrate time-series schedulers from ET to PT and remove deprecated no-op schedulers
- [PT PDR Rate Limit Fixes] 47-51_BE-CHORE-AV-ENDPOINTS: Tune Cloud Tasks rate limits and remove redundant job delay

### Fixed
- [PT PDR Rate Limit Fixes] 47-51_BE-BUGFIX-AV-ENDPOINTS: Fix duplicate PDR messages with atomic run completion claim

### Added
- [PT PDR Rate Limit Fixes] 47-51_DOCS-DOCS-AV-ENDPOINTS: Add Topic #47 docs (PRD, IMPL, TEST, code review)

## [2026-08-18]

### Added
- [SA UI HT Endpoint Integration] 17-27_BE-IMPL-AV-ENDPOINTS: Accept Firebase user auth for technical indicators endpoint
- [SA UI HT Endpoint Integration] 17-27_FE-IMPL-AV-ENDPOINTS: Apply review fixes and add integration tests for Hilbert Transform indicators
- [SA UI HT Endpoint Integration] 17-27_DOCS-AV-ENDPOINTS: Add code review doc for Tasks #24-27 batched review

### Changed
- [SA UI HT Endpoint Integration] 17-27_CHORE-AV-ENDPOINTS: Remove @topic tags from shipped files

## [2026-08-16]

### Added
- [SA UI HT Endpoint Integration] 17-23_FE-IMPL-AV-ENDPOINTS: Add partner endpoint config and shared enums
- [SA UI HT Endpoint Integration] 17-23_FE-IMPL-AV-ENDPOINTS: Add TechnicalIndicatorsService with unit tests
- [SA UI HT Endpoint Integration] 17-23_DOCS-AV-ENDPOINTS: Add PRD, IMPL, TEST, and CODE-REVIEW docs for Topic #17
- [SA UI HT Endpoint Integration] 17-24_FE-IMPL-AV-ENDPOINTS: Refactor ChartViewStore with IndicatorState and fetch logic
- [SA UI HT Endpoint Integration] 17-24_FE-IMPL-AV-ENDPOINTS: Consolidate local HT calc toggles into single control
- [SA UI HT Endpoint Integration] 17-24_DOCS-AV-ENDPOINTS: Add code review doc for Task #24
- [SA UI HT Endpoint Integration] 17-25_FE-IMPL-AV-ENDPOINTS: Add indicator toggles, series_type dropdown, and sine display mode
- [SA UI HT Endpoint Integration] 17-25_DOCS-AV-ENDPOINTS: Add code review doc for Task #25
- [SA UI HT Endpoint Integration] 17-26_FE-IMPL-AV-ENDPOINTS: Add multi-pane chart layout for endpoint indicators
- [SA UI HT Endpoint Integration] 17-26_DOCS-AV-ENDPOINTS: Add code review doc for Task #26

### Fixed
- [SA UI HT Endpoint Integration] 17-23_FE-CHORE-AV-ENDPOINTS: Fix pre-existing test infrastructure bugs

### Changed
- [SA UI HT Endpoint Integration] 17-23_CHORE-AV-ENDPOINTS: Remove @topic tags from shipped files
- [SA UI HT Endpoint Integration] 17-24_CHORE-AV-ENDPOINTS: Remove @topic tags from shipped files
- [SA UI HT Endpoint Integration] 17-25_CHORE-AV-ENDPOINTS: Remove @topic tags from shipped files
- [SA UI HT Endpoint Integration] 17-25_CHORE-AV-ENDPOINTS: Add .devin/mcp_config.local.json to gitignore
- [SA UI HT Endpoint Integration] 17-26_CHORE-AV-ENDPOINTS: Remove @topic tags from shipped files

## [2026-08-15]

### Added
- [Alpha Vantage Endpoint Expansion] 5-12_DOCS-AV-ENDPOINTS: Add Hilbert Transform PRD, implementation plan, and test plan
- [Alpha Vantage Endpoint Expansion] 5-12_BE-IMPL-AV-ENDPOINTS: Add Hilbert Transform enum entries and endpoint configs
- [Alpha Vantage Endpoint Expansion] 5-12_BE-IMPL-AV-ENDPOINTS: Add technical indicators config module and barrel export
- [Alpha Vantage Endpoint Expansion] 5-12_BE-TEST-AV-ENDPOINTS: Add unit and consistency tests for Hilbert Transform config
- [Alpha Vantage Endpoint Expansion] 5-12_DOCS-AV-ENDPOINTS: Add code review doc for Hilbert Transform config
- [Alpha Vantage Endpoint Expansion] 5-13_BE-IMPL-AV-ENDPOINTS: Add technical-indicators partner endpoint with typed error mapping
- [Alpha Vantage Endpoint Expansion] 5-13_BE-TEST-AV-ENDPOINTS: Add unit tests for technical-indicators partner endpoint
- [Alpha Vantage Endpoint Expansion] 5-13_DOCS-AV-ENDPOINTS: Add code review doc for technical-indicators partner endpoint
- [Alpha Vantage Endpoint Expansion] 5-14_BE-IMPL-AV-ENDPOINTS: Export technical-indicators partner endpoint and update inventory
- [Alpha Vantage Endpoint Expansion] 5-14_DOCS-AV-ENDPOINTS: Add code review doc for Task #14

### Changed
- [Alpha Vantage Endpoint Expansion] 5-13_CHORE-AV-ENDPOINTS: Remove @topic tags from shipped files
- [Alpha Vantage Endpoint Expansion] 5-14_CHORE-AV-ENDPOINTS: Remove @topic tags from shipped files
