**Topic:** Time-series data integrity  
**Topic Slug:** time-series-data-integrity  
**Issue:** #270  
**Topic Parent:** #270  
**Task:** #272  
**Domain:** PARTNER  
**Type:** CODE-REVIEW  
**Status:** Complete  
**Created:** 2026-11-30  
**Last Updated:** 2026-11-30  

# Code Review — Task #272: W/M merge ghost bars — stale/out-of-order merges leave permanent interim bars mid-tail

## Pass sequence

```text
First pass complete — 3 axes produced: 1 major found independently by all three axes (reverse-straddle hole: a stale prior-year-dated bar of a straddle week re-appends into the prior-year shard the sweep just emptied → permanent cross-shard ghost), 1 major (sweep wrote the prior-year doc BEFORE the authoritative shard write → mid-failure leaves the week in neither shard), 1 medium (guard script's process.exit on FAIL bypassed cleanup), plus minors (weekStart triplicated writer↔census, displaced-bar ac/dv provenance dropped, census barDate lacked the NaN guard, no sweep logging, missing multi-dup/straddle-replay/Good-Friday tests) and nits
Second pass complete — all majors/minors fixed and re-verified: reverse-straddle guard + deferred post-write sweeps + ac/dv/sc provenance carry implemented, weekStart hoisted to bar-status.service (writer + census + cleanup-weekly share one definition), guard restructured to cleanup-then-exit, 4 new tests (multi-dup displacement, reverse-straddle stale replay, legit prior-shard interim placement, Good Friday); 1413/1413 tests green, prod ghost-guard re-run 17/17 PASS, census spot-check clean
Convergence: PASS — every critical/major finding resolved and proven on prod; residual items are accepted-risk flags and deferred ops scope (no-transaction read-modify-write, W/M reseed for the 260 existing violations)
```

## Scope reviewed

- `functions/src/v2/alpha-vantage/firestore/av-weekly-bar.writer.ts` — merge core rewritten (last-2 window bars, per-period dedupe, staleness gate, sc/ac/dv provenance carry, forward sweep + reverse-straddle guard, deferred post-write sweeps)
- `functions/src/v2/alpha-vantage/firestore/av-monthly-bar.writer.ts` — staleness gate in the monthKey dedupe; `barDateOf` consolidation
- `functions/src/v2/common/bar-status/bar-status.service.ts` — `nextTradingDay`/`prevTradingDay` NYSE-holiday off-by-one fix (discovered during census work); `weekStart` hoisted here
- `functions/src/v2/alpha-vantage/logic/split-math.ts` — `barDateOf` exported
- Tests: `av-wm-merge-ghost-bars.test.ts` (11), `bar-status.service.test.ts` (11)
- Verify: `av-data-272-ghost-guard.ts` (mutating, 17 checks, prod PASS), `av-data-272-ghost-census.ts` (read-only, ran prod: 260 violations + 3265 interim remainders), `av-data-272.md` guide, README index rows
- Out of scope (other sessions'): `functions/scripts/verify/run-all.ts` + README #305 rows, `planning/bar-status-plan.md`

## Axis summaries

### Standards

No criticals. File sizes/SRP clean (389/303/176 lines); `sameWeek` and `toEtLocalDate` fully removed; patterns, type contracts, and test conventions match the #271 seam. Findings: `weekStart` triplication with semantic coupling (writer↔census) — **fixed** (hoisted to bar-status.service); displaced-bar provenance asymmetry vs monthly — **fixed** (`ac`/`dv`/`sc` carry, `barStatus` deliberately not inherited); silent cross-shard deletion — **fixed** (`aFH mWCWIS straddle_sweep` log); census `barDate` lacked `barDateOf`'s NaN guard — **fixed** (imported); `WeeklyMergeShardArgs` JSDoc — **fixed**. The non-atomic straddle write was routed to correctness as the majors below.

### Spec

All issue criteria MET after fixes: within-shard one-bar-per-week incl. multi-dup collapse; stale/out-of-order merge is a no-op (equal-date overwrite heals as designed); prior-week missed-close heal via last-2 processing; monthly revert guard; forward sweep + reverse-straddle guard close the year-boundary hole both directions; phantom-anchor sc interaction bounded (invariant now holds at write time); holiday fix verified tz-correct; census asserts the invariant with exit-1 gate. Deferred: missed closes >1 week back (need reseed — the 3265 remainders), prior-year shard split application (existing #270 scope note).

### Thermo-nuclear

M1 reverse-straddle resurrection — **fixed** (next-shard week check skips stale prior-year replays; proven on prod by guard Scenario D). M2 sweep-before-write ordering — **fixed** (sweeps deferred until after the authoritative shard write; failure mode degrades to benign self-healing dup). m4 provenance asymmetry — **fixed**. m7 guard exit bypassing cleanup — **fixed** (failures collected, cleanup runs, then exit). M3 concurrent read-modify-write — **accepted risk, flagged**: writers have no transactions anywhere (pre-existing pattern); racing merges can lost-update. The straddle logic remains correct under serialization; a future hardening pass would batch/transaction the two-doc writes.

## Findings by severity

### Critical — none

### Major — all fixed

1. Reverse-straddle resurrection (all 3 axes): stale prior-year-dated straddle bar skipped no gate → cross-shard ghost. Fixed at `av-weekly-bar.writer.ts` reverse-straddle guard + `nextYearShardHasWeek`; prod-proven (weekly D).
2. Sweep-before-write ordering (Thermo M2): prior-shard deletion committed before the authoritative write. Fixed — sweeps collected per-bar, executed after `ref.set`.
3. Guard cleanup bypass on FAIL (Thermo m7): `process.exit(1)` inside `assert` stranded VERIFY-272 docs. Fixed — failures collected, cleanup then exit.

### Minor — all fixed

weekStart triplication; ac/dv provenance drop; census missing NaN guard + UTC-today + full-doc fetch (now `barDateOf`, `todayEtDate`, `listDocuments`); silent sweep (logged); missing WeeklyMergeShardArgs JSDoc; monthly `ensureDate` duplication (now `barDateOf`); missing tests: multi-dup, reverse straddle ×2, Good Friday (all added).

### Nit / accepted-risk flags (no action this change)

- No-transaction read-modify-write across all writers — racing merges can lost-update; the new logic stays correct under serialization, but a racing write can theoretically resurrect a swept bar. Flag for a future hardening task.
- Stale gap-fill of absent weeks still appends behind the tip — intended (real AV data); census flags the planted interim as `weekly-interim-remainder`.
- Missed closes >1 window back never self-heal — the reseed is the repair vehicle; census is its assertion tool.
- Stale merges still rewrite doc metadata (`updatedAt`, aggregates) — semantic no-op for `bars`.
- `time-series-run-completion.publisher.ts` + `intraday-snapshot-jobs.aggregator.ts` consume the fixed trading-day helpers — their emitted barStatus/run-completion values now correctly skip holidays (intended, observable downstream).
- Healed interior bars keep `barStatus: undefined` (deliberate — serve-time `d < todayEt → 1` inference covers them).

## Test results

- `npx jest`: **1413/1413 pass** (118 suites) — incl. 11 ghost-bar + 11 bar-status new tests; `npx tsc --noEmit` clean.
- Prod verify: `av-data-272-ghost-guard.ts` **17/17 PASS** (weekly A stale-window no-op, B prior-week heal, C straddle sweep, D reverse-straddle replay guard; monthly A revert-guard, B heal) — self-cleaning confirmed.
- Prod census: 931 symbols — 260 one-bar-per-period violations (pre-existing damage, reseed scope) + 3265 informational interim remainders; holiday false-positives eliminated by the trading-day fix.

## Verdict

**PASS** — every major finding fixed and proven (unit + prod). Accepted-risk items are flagged above; the W/M reseed for the 260 existing violations remains as the separate ops step the issue calls for.
