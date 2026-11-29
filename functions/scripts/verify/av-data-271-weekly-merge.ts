/**
 * Verification script for Task #271 — weekly merge writer split idempotency.
 *
 * Calls mergeWeeklyCompactWindowIntoShards() for real against prod on a probe
 * symbol (VERIFY-271) whose identity cannot collide with real pipeline data:
 *
 *  Scenario A (prod-realistic): the year shard looks like a post-backfill doc
 *    written before appliedSplits tracking existed — the split-week bar still
 *    carries its sc marker, pre-split bars are already divided, no
 *    appliedSplits field. Asserts the merge does NOT re-divide stored bars,
 *    stamps appliedSplits with the recorded split date, and a second merge is
 *    a complete no-op.
 *  Scenario B (new split arrival): a new splitHistory entry in-range causes
 *    exactly one injection + backwards pass; re-running is a no-op.
 *
 * Mutating: writes + deletes symbol-data/VERIFY-271, its
 * sa-time-series/av-weekly-adjusted parent doc, and its years/{year} shard
 * in prod. Requires GCLOUD_PROJECT=alpha-vantage-proxy-api + ADC auth with
 * Firestore write on prod.
 * Run manually — not part of run-all.ts.
 *
 * Usage: npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-271-weekly-merge.ts
 */
import { db } from '../../src/firebase-admin-init';
import { Timestamp } from 'firebase-admin/firestore';
import { AlphaVantageEndpoint } from '@shared/alpha-vantage';
import { ApiProvider } from '@shared/core';
import { FirestoreCollection } from '@shared/firestore';
import type { CompactBar } from '@shared/alpha-vantage';
import { getSymbolTimeSeriesDocPath, getSymbolTimeSeriesYearDocPath } from '../../src/v2/common/firestore/firestore-paths';
import { mergeWeeklyCompactWindowIntoShards } from '../../src/v2/alpha-vantage/firestore/av-weekly-bar.writer';

const SYMBOL = 'VERIFY-271';
const ENDPOINT = AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED;
const SYMBOL_DOC = `${FirestoreCollection.SYMBOL_DATA}/${SYMBOL}`;
const PARENT_DOC = getSymbolTimeSeriesDocPath(SYMBOL, ENDPOINT, ApiProvider.ALPHA_VANTAGE);
const SHARD_2020 = getSymbolTimeSeriesYearDocPath(SYMBOL, ENDPOINT, ApiProvider.ALPHA_VANTAGE, 2020);

function assert(condition: boolean, message: string): void {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exit(1);
  }
  console.log(`PASS: ${message}`);
}

function approx(a: number | undefined, b: number): boolean {
  return a != null && Math.abs(a - b) < 0.001;
}

function mkBar(d: string, o: number, h: number, l: number, c: number, v: number, sc?: number): CompactBar {
  return {
    t: new Date(`${d}T00:00:00.000Z`).getTime(),
    d,
    o, h, l, c, v,
    sc,
    ic: null,
    ipc: null,
  } as CompactBar;
}

async function getShardBars(): Promise<CompactBar[]> {
  const snap = await db.doc(SHARD_2020).get();
  return (snap.get('bars') ?? []) as CompactBar[];
}

async function getAppliedSplits(): Promise<string[] | undefined> {
  const snap = await db.doc(SHARD_2020).get();
  return snap.get('appliedSplits');
}

async function cleanup(): Promise<void> {
  // bumpTimeSeriesTopLevelMetadata writes the parent doc — must be deleted
  // explicitly; removing symbol-data/VERIFY-271 does not cascade.
  await db.doc(PARENT_DOC).delete().catch(() => undefined);
  await db.doc(SHARD_2020).delete().catch(() => undefined);
  await db.doc(SYMBOL_DOC).delete().catch(() => undefined);
}

async function main() {
  console.log('--- Cleanup any leftover probe docs ---');
  await cleanup();

  console.log('\n--- Seed symbol doc with one recorded split (2020-06-15 x2) ---');
  await db.doc(SYMBOL_DOC).set({
    splitHistory: [{ date: '2020-06-15', factor: 2 }],
  });

  console.log('\n--- Seed 2020 shard in post-backfill state (pre-adjusted, marker retained, no appliedSplits) ---');
  await db.doc(SHARD_2020).set({
    bars: [
      mkBar('2020-06-05', 49, 51, 48, 50, 1_000_000),      // already ÷2
      mkBar('2020-06-12', 50, 52, 49, 50.5, 1_100_000),   // already ÷2
      mkBar('2020-06-19', 51, 53, 50, 52, 2_000_000, 2),  // split-week marker
      mkBar('2020-06-26', 52, 56, 51, 55, 1_500_000),     // post-split
    ],
    count: 4,
    updatedAt: Timestamp.now(),
  });

  console.log('\n--- Scenario A: merge next week (2020-07-03) twice ---');
  const nextWeek = [{ date: '2020-07-03', open: 55, high: 59, low: 54, close: 58, volume: 1_400_000 }];
  await mergeWeeklyCompactWindowIntoShards({ symbol: SYMBOL, endpoint: ENDPOINT, storageBars: nextWeek });

  let bars = await getShardBars();
  assert(bars.length === 5, 'new week appended');
  assert(approx(bars.find(b => b.d === '2020-06-05')?.c, 50), 'pre-split bar NOT re-divided (stays 50)');
  assert(approx(bars.find(b => b.d === '2020-06-19')?.c, 52), 'split-week bar untouched (stays 52)');
  assert((await getAppliedSplits() ?? []).join(',') === '2020-06-15', 'appliedSplits stamped with split-event date');

  await mergeWeeklyCompactWindowIntoShards({ symbol: SYMBOL, endpoint: ENDPOINT, storageBars: nextWeek });
  bars = await getShardBars();
  assert(bars.length === 5, 'second merge: no duplicate bar');
  assert(approx(bars.find(b => b.d === '2020-06-05')?.c, 50), 'second merge: still no re-division');

  console.log('\n--- Scenario B: new splitHistory entry (2020-07-06 x3) applies exactly once ---');
  await db.doc(SYMBOL_DOC).set({
    splitHistory: [{ date: '2020-06-15', factor: 2 }, { date: '2020-07-06', factor: 3 }],
  });

  const wk = [{ date: '2020-07-10', open: 58, high: 60, low: 57, close: 59, volume: 1_600_000 }];
  await mergeWeeklyCompactWindowIntoShards({ symbol: SYMBOL, endpoint: ENDPOINT, storageBars: wk });

  bars = await getShardBars();
  assert(approx(bars.find(b => b.d === '2020-06-05')?.c, 50 / 3), 'new split divided pre-split bars once (50→16.6667)');
  assert(approx(bars.find(b => b.d === '2020-07-10')?.c, 59), 'post-split bar not adjusted');
  assert((await getAppliedSplits() ?? []).join(',') === '2020-06-15,2020-07-06', 'appliedSplits holds both split dates');

  await mergeWeeklyCompactWindowIntoShards({ symbol: SYMBOL, endpoint: ENDPOINT, storageBars: wk });
  bars = await getShardBars();
  assert(approx(bars.find(b => b.d === '2020-06-05')?.c, 50 / 3), 'repeat merge: no second division (not 5.5556)');

  console.log('\n--- Cleanup probe docs ---');
  await cleanup();
  console.log('\n=== All verification checks passed ===');
}

main().catch(async (e) => {
  console.error(e);
  await cleanup().catch(() => undefined);
  process.exit(1);
});
