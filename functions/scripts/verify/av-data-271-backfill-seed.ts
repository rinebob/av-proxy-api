/**
 * Verification script for Task #271 — saveAvTimeSeriesData appliedSplits seeding.
 *
 * Calls saveAvTimeSeriesData() for real against prod on a probe symbol
 * (VERIFY-271) whose identity cannot collide with real pipeline data, for all
 * three intervals:
 *
 *  WEEKLY:  splitHistory entry is injected onto the week containing the split;
 *           every written year shard gets appliedSplits stamped with the
 *           split-event date and pre-split bars are divided exactly once.
 *  MONTHLY: same on the all/data doc.
 *  DAILY:   provider splitCoefficient markers seed appliedSplits from the
 *           ex-date bar's date.
 *
 * Mutating: writes + deletes symbol-data/VERIFY-271 and its
 * sa-time-series/{av-weekly,av-monthly,av-daily}-adjusted docs in prod.
 * skipSplitPersistence is passed so no split-events docs are written.
 * Run manually — not part of run-all.ts.
 *
 * Usage: npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-271-backfill-seed.ts
 */
import { db } from '../../src/firebase-admin-init';
import { AlphaVantageEndpoint, TimeSeriesInterval } from '@shared/alpha-vantage';
import { ApiProvider } from '@shared/core';
import { FirestoreCollection } from '@shared/firestore';
import type { CompactBar } from '@shared/alpha-vantage';
import {
  getSymbolTimeSeriesDocPath,
  getSymbolTimeSeriesYearDocPath,
  getSymbolTimeSeriesAllDocPath,
} from '../../src/v2/common/firestore/firestore-paths';
import { saveAvTimeSeriesData } from '../../src/v2/alpha-vantage/firestore/av-time-series.writer';

const SYMBOL = 'VERIFY-271';
const SYMBOL_DOC = `${FirestoreCollection.SYMBOL_DATA}/${SYMBOL}`;

const WEEKLY_EP = AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED;
const MONTHLY_EP = AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED;
const DAILY_EP = AlphaVantageEndpoint.TIME_SERIES_DAILY_ADJUSTED;

const WEEKLY_PARENT = getSymbolTimeSeriesDocPath(SYMBOL, WEEKLY_EP, ApiProvider.ALPHA_VANTAGE);
const WEEKLY_2020 = getSymbolTimeSeriesYearDocPath(SYMBOL, WEEKLY_EP, ApiProvider.ALPHA_VANTAGE, 2020);
const WEEKLY_2021 = getSymbolTimeSeriesYearDocPath(SYMBOL, WEEKLY_EP, ApiProvider.ALPHA_VANTAGE, 2021);
const MONTHLY_PARENT = getSymbolTimeSeriesDocPath(SYMBOL, MONTHLY_EP, ApiProvider.ALPHA_VANTAGE);
const MONTHLY_ALL = getSymbolTimeSeriesAllDocPath(SYMBOL, MONTHLY_EP, ApiProvider.ALPHA_VANTAGE);
const DAILY_PARENT = getSymbolTimeSeriesDocPath(SYMBOL, DAILY_EP, ApiProvider.ALPHA_VANTAGE);
const DAILY_2020 = getSymbolTimeSeriesYearDocPath(SYMBOL, DAILY_EP, ApiProvider.ALPHA_VANTAGE, 2020);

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

async function cleanup(): Promise<void> {
  for (const p of [
    WEEKLY_PARENT, WEEKLY_2020, WEEKLY_2021,
    MONTHLY_PARENT, MONTHLY_ALL,
    DAILY_PARENT, DAILY_2020,
    SYMBOL_DOC,
  ]) {
    await db.doc(p).delete().catch(() => undefined);
  }
}

async function main() {
  console.log('--- Cleanup any leftover probe docs ---');
  await cleanup();

  console.log('\n--- Seed symbol doc with one recorded split (2020-06-15 x2) ---');
  await db.doc(SYMBOL_DOC).set({
    splitHistory: [{ date: '2020-06-15', factor: 2 }],
  });

  console.log('\n--- WEEKLY backfill: bars spanning the split, one post-split week in 2021 ---');
  await saveAvTimeSeriesData([
    { date: '2020-06-05', open: 98, high: 102, low: 96, close: 100, volume: 1_000_000 },
    { date: '2020-06-12', open: 100, high: 104, low: 98, close: 101, volume: 1_100_000 },
    { date: '2020-06-19', open: 51, high: 53, low: 50, close: 52, volume: 2_000_000 },
    { date: '2020-06-26', open: 52, high: 56, low: 51, close: 55, volume: 1_500_000 },
    { date: '2021-01-08', open: 60, high: 62, low: 59, close: 61, volume: 1_300_000 },
  ], SYMBOL, WEEKLY_EP, TimeSeriesInterval.WEEKLY, { skipSplitPersistence: true });

  const wk2020 = (await db.doc(WEEKLY_2020).get()).data();
  const wk2021 = (await db.doc(WEEKLY_2021).get()).data();
  assert((wk2020?.bars as CompactBar[]).some(b => b.d === '2020-06-19' && b.sc === 2), 'weekly: sc marker injected on split-week bar');
  assert(approx((wk2020?.bars as CompactBar[]).find(b => b.d === '2020-06-05')?.c, 50), 'weekly: pre-split bars divided once (100→50)');
  assert((wk2020?.appliedSplits ?? []).join(',') === '2020-06-15', 'weekly: 2020 shard appliedSplits stamped');
  assert((wk2021?.appliedSplits ?? []).join(',') === '2020-06-15', 'weekly: fully post-split 2021 shard also stamped');

  console.log('\n--- MONTHLY backfill ---');
  await saveAvTimeSeriesData([
    { date: '2020-05-29', open: 98, high: 102, low: 96, close: 100, volume: 10_000_000 },
    { date: '2020-06-30', open: 51, high: 53, low: 50, close: 52, volume: 20_000_000 },
    { date: '2020-07-31', open: 52, high: 56, low: 51, close: 55, volume: 15_000_000 },
  ], SYMBOL, MONTHLY_EP, TimeSeriesInterval.MONTHLY, { skipSplitPersistence: true });

  const moAll = (await db.doc(MONTHLY_ALL).get()).data();
  assert(approx((moAll?.bars as CompactBar[]).find(b => b.d === '2020-05-29')?.c, 50), 'monthly: pre-split bar divided once (100→50)');
  assert((moAll?.appliedSplits ?? []).join(',') === '2020-06-15', 'monthly: all/doc appliedSplits stamped');

  console.log('\n--- DAILY backfill (provider sc markers) ---');
  await saveAvTimeSeriesData([
    { date: '2020-06-12', open: 98, high: 102, low: 96, close: 100, volume: 500_000 },
    { date: '2020-06-15', open: 51, high: 53, low: 50, close: 52, volume: 900_000, splitCoefficient: 2 },
    { date: '2020-06-16', open: 52, high: 54, low: 51, close: 53, volume: 600_000 },
  ], SYMBOL, DAILY_EP, TimeSeriesInterval.DAILY, { skipSplitPersistence: true });

  const dy2020 = (await db.doc(DAILY_2020).get()).data();
  assert(approx((dy2020?.bars as CompactBar[]).find(b => b.d === '2020-06-12')?.c, 50), 'daily: pre-split bar divided once (100→50)');
  assert((dy2020?.appliedSplits ?? []).join(',') === '2020-06-15', 'daily: shard appliedSplits stamped from provider sc date');

  console.log('\n--- Cleanup probe docs ---');
  await cleanup();
  console.log('\n=== All verification checks passed ===');
}

main().catch(async (e) => {
  console.error(e);
  await cleanup().catch(() => undefined);
  process.exit(1);
});
