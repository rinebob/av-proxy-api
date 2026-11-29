/**
 * Verification script for Task #271 — monthly merge writer split idempotency.
 *
 * Calls mergeMonthlyCompactWindowIntoAllDocs() for real against prod on a probe
 * symbol (VERIFY-271) whose identity cannot collide with real pipeline data:
 *
 *  Scenario A (prod-realistic): the all/data doc looks like a post-backfill doc
 *    written before appliedSplits tracking existed — the split-month bar still
 *    carries its sc marker, pre-split bars are already divided, no
 *    appliedSplits field. Asserts the merge does NOT re-divide stored bars,
 *    stamps appliedSplits with the recorded split date, and a second merge is
 *    a complete no-op.
 *  Scenario B (new split arrival): a new splitHistory entry in-range causes
 *    exactly one injection + backwards pass; re-running is a no-op.
 *
 * Mutating: writes + deletes symbol-data/VERIFY-271, its
 * sa-time-series/av-monthly-adjusted parent doc, and its all/data doc in
 * prod. Requires GCLOUD_PROJECT=alpha-vantage-proxy-api + ADC auth with
 * Firestore write on prod.
 * Run manually — not part of run-all.ts.
 *
 * Usage: npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-271-monthly-merge.ts
 */
import { db } from '../../src/firebase-admin-init';
import { Timestamp } from 'firebase-admin/firestore';
import { AlphaVantageEndpoint } from '@shared/alpha-vantage';
import { ApiProvider } from '@shared/core';
import { FirestoreCollection } from '@shared/firestore';
import type { CompactBar } from '@shared/alpha-vantage';
import { getSymbolTimeSeriesDocPath, getSymbolTimeSeriesAllDocPath } from '../../src/v2/common/firestore/firestore-paths';
import { mergeMonthlyCompactWindowIntoAllDocs } from '../../src/v2/alpha-vantage/firestore/av-monthly-bar.writer';

const SYMBOL = 'VERIFY-271';
const ENDPOINT = AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED;
const SYMBOL_DOC = `${FirestoreCollection.SYMBOL_DATA}/${SYMBOL}`;
const PARENT_DOC = getSymbolTimeSeriesDocPath(SYMBOL, ENDPOINT, ApiProvider.ALPHA_VANTAGE);
const ALL_DOC = getSymbolTimeSeriesAllDocPath(SYMBOL, ENDPOINT, ApiProvider.ALPHA_VANTAGE);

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

async function getBars(): Promise<CompactBar[]> {
  const snap = await db.doc(ALL_DOC).get();
  return (snap.get('bars') ?? []) as CompactBar[];
}

async function getAppliedSplits(): Promise<string[] | undefined> {
  const snap = await db.doc(ALL_DOC).get();
  return snap.get('appliedSplits');
}

async function cleanup(): Promise<void> {
  // bumpTimeSeriesTopLevelMetadata writes the parent doc — must be deleted
  // explicitly; removing symbol-data/VERIFY-271 does not cascade.
  await db.doc(PARENT_DOC).delete().catch(() => undefined);
  await db.doc(ALL_DOC).delete().catch(() => undefined);
  await db.doc(SYMBOL_DOC).delete().catch(() => undefined);
}

async function main() {
  console.log('--- Cleanup any leftover probe docs ---');
  await cleanup();

  console.log('\n--- Seed symbol doc with one recorded split (2020-06-15 x2) ---');
  await db.doc(SYMBOL_DOC).set({
    splitHistory: [{ date: '2020-06-15', factor: 2 }],
  });

  console.log('\n--- Seed all/data in post-backfill state (pre-adjusted, marker retained, no appliedSplits) ---');
  await db.doc(ALL_DOC).set({
    bars: [
      mkBar('2020-04-30', 49, 51, 48, 50, 10_000_000),     // already ÷2
      mkBar('2020-05-29', 50, 52, 49, 50.5, 11_000_000),  // already ÷2
      mkBar('2020-06-30', 51, 53, 50, 52, 20_000_000, 2), // split-month marker
      mkBar('2020-07-31', 52, 56, 51, 55, 15_000_000),    // post-split
    ],
    count: 4,
    updatedAt: Timestamp.now(),
  });

  console.log('\n--- Scenario A: merge next month (2020-08-31) twice ---');
  const nextMonth = [{ date: '2020-08-31', open: 55, high: 59, low: 54, close: 58, volume: 14_000_000 }];
  await mergeMonthlyCompactWindowIntoAllDocs({ symbol: SYMBOL, endpoint: ENDPOINT, storageBars: nextMonth });

  let bars = await getBars();
  assert(bars.some(b => b.d === '2020-08-31'), 'new month present');
  assert(approx(bars.find(b => b.d === '2020-04-30')?.c, 50), 'pre-split bar NOT re-divided (stays 50)');
  assert(approx(bars.find(b => b.d === '2020-06-30')?.c, 52), 'split-month bar untouched (stays 52)');
  assert((await getAppliedSplits() ?? []).join(',') === '2020-06-15', 'appliedSplits stamped with split-event date');

  await mergeMonthlyCompactWindowIntoAllDocs({ symbol: SYMBOL, endpoint: ENDPOINT, storageBars: nextMonth });
  bars = await getBars();
  assert(approx(bars.find(b => b.d === '2020-04-30')?.c, 50), 'second merge: still no re-division');

  console.log('\n--- Scenario B: new splitHistory entry (2020-09-07 x3) applies exactly once ---');
  await db.doc(SYMBOL_DOC).set({
    splitHistory: [{ date: '2020-06-15', factor: 2 }, { date: '2020-09-07', factor: 3 }],
  });

  const mo = [{ date: '2020-09-30', open: 58, high: 60, low: 57, close: 59, volume: 16_000_000 }];
  await mergeMonthlyCompactWindowIntoAllDocs({ symbol: SYMBOL, endpoint: ENDPOINT, storageBars: mo });

  bars = await getBars();
  assert(approx(bars.find(b => b.d === '2020-04-30')?.c, 50 / 3), 'new split divided pre-split bars once (50→16.6667)');
  assert(approx(bars.find(b => b.d === '2020-09-30')?.c, 59), 'post-split bar not adjusted');
  assert((await getAppliedSplits() ?? []).join(',') === '2020-06-15,2020-09-07', 'appliedSplits holds both split dates');

  await mergeMonthlyCompactWindowIntoAllDocs({ symbol: SYMBOL, endpoint: ENDPOINT, storageBars: mo });
  bars = await getBars();
  assert(approx(bars.find(b => b.d === '2020-04-30')?.c, 50 / 3), 'repeat merge: no second division (not 5.5556)');

  console.log('\n--- Cleanup probe docs ---');
  await cleanup();
  console.log('\n=== All verification checks passed ===');
}

main().catch(async (e) => {
  console.error(e);
  await cleanup().catch(() => undefined);
  process.exit(1);
});
