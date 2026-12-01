/**
 * Verification script for Task #272 — W/M merge ghost-bar guard.
 *
 * Calls mergeWeeklyCompactWindowIntoShards() and
 * mergeMonthlyCompactWindowIntoAllDocs() for real against prod on a probe
 * symbol (VERIFY-272) whose identity cannot collide with real pipeline data:
 *
 *  Weekly A (stale-window no-op): stored tip is a newer-week interim; a merge
 *    whose window's last-2 bars are older must not append behind the tip.
 *  Weekly B (missed-close heal): a week left interim (Thursday label) is
 *    replaced by the final bar the next fresh window carries.
 *  Weekly C (straddle sweep): a same-week interim in the prior-year shard is
 *    swept when the week's final bar lands in the new-year shard — even when
 *    the new-year shard already holds bars.
 *  Weekly D (reverse straddle): a stale window replaying a prior-year-dated
 *    interim of the swept straddle week must NOT re-append into the
 *    prior-year shard — the next-year shard is authoritative for that week.
 *  Monthly A (stale revert guard): a stale window must not monthKey-replace
 *    stored finals with interim snapshots.
 *  Monthly B (missed-close heal): a month left interim is finalized by the
 *    next fresh window's prior-month bar.
 *
 * Mutating: writes + deletes symbol-data/VERIFY-272, its sa-time-series
 * av-weekly-adjusted parent + years/{2025,2026} shards, and
 * av-monthly-adjusted parent + all/data doc in prod.
 * Requires GCLOUD_PROJECT=alpha-vantage-proxy-api + ADC auth with Firestore
 * write on prod. Run manually — not part of run-all.ts.
 *
 * Usage: npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-272-ghost-guard.ts
 */
import { db } from '../../src/firebase-admin-init';
import { AlphaVantageEndpoint } from '@shared/alpha-vantage';
import { ApiProvider } from '@shared/core';
import { FirestoreCollection } from '@shared/firestore';
import type { CompactBar } from '@shared/alpha-vantage';
import {
  getSymbolTimeSeriesDocPath,
  getSymbolTimeSeriesYearDocPath,
  getSymbolTimeSeriesAllDocPath,
} from '../../src/v2/common/firestore/firestore-paths';
import { mergeWeeklyCompactWindowIntoShards } from '../../src/v2/alpha-vantage/firestore/av-weekly-bar.writer';
import { mergeMonthlyCompactWindowIntoAllDocs } from '../../src/v2/alpha-vantage/firestore/av-monthly-bar.writer';

const SYMBOL = 'VERIFY-272';
const VENDOR = ApiProvider.ALPHA_VANTAGE;
const W_ENDPOINT = AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED;
const M_ENDPOINT = AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED;
const SYMBOL_DOC = `${FirestoreCollection.SYMBOL_DATA}/${SYMBOL}`;
const W_PARENT = getSymbolTimeSeriesDocPath(SYMBOL, W_ENDPOINT, VENDOR);
const M_PARENT = getSymbolTimeSeriesDocPath(SYMBOL, M_ENDPOINT, VENDOR);
const W_2025 = getSymbolTimeSeriesYearDocPath(SYMBOL, W_ENDPOINT, VENDOR, 2025);
const W_2026 = getSymbolTimeSeriesYearDocPath(SYMBOL, W_ENDPOINT, VENDOR, 2026);
const M_ALL = getSymbolTimeSeriesAllDocPath(SYMBOL, M_ENDPOINT, VENDOR);

// Failures are collected (not exited on) so cleanup() always runs before the
// process exits — a hard process.exit(1) inside a check would strand the
// VERIFY-272 docs on prod.
const failures: string[] = [];
function assert(condition: boolean, message: string): void {
  if (!condition) {
    failures.push(message);
    console.error(`FAIL: ${message}`);
    return;
  }
  console.log(`PASS: ${message}`);
}

function mkBar(d: string, c: number, extra: Partial<CompactBar> = {}): CompactBar {
  return { t: new Date(`${d}T00:00:00.000Z`).getTime(), d, o: c, h: c, l: c, c, v: 1000, ic: null, ipc: null, ...extra } as CompactBar;
}

const sBar = (date: string, close: number) => ({ date, open: close, high: close, low: close, close, volume: 1000 });

async function getBars(path: string): Promise<CompactBar[]> {
  const snap = await db.doc(path).get();
  return (snap.get('bars') ?? []) as CompactBar[];
}

async function cleanup(): Promise<void> {
  // bumpTimeSeriesTopLevelMetadata writes parent docs — delete explicitly.
  for (const p of [W_PARENT, M_PARENT, W_2025, W_2026, M_ALL, SYMBOL_DOC]) {
    await db.doc(p).delete().catch(() => undefined);
  }
}

async function main() {
  await cleanup(); // fresh slate

  // --- Weekly A: stale-window no-op -----------------------------------
  await db.doc(SYMBOL_DOC).set({ splitHistory: [] });
  await db.doc(W_2026).set({
    bars: [
      mkBar('2026-11-13', 40, { barStatus: 1 }),
      mkBar('2026-11-20', 45, { barStatus: 1 }),
      mkBar('2026-11-27', 50, { barStatus: 0 }),
    ],
  });
  await mergeWeeklyCompactWindowIntoShards({
    symbol: SYMBOL, endpoint: W_ENDPOINT,
    storageBars: [sBar('2026-11-13', 40), sBar('2026-11-19', 44)],
  });
  let bars = await getBars(W_2026);
  assert(bars.length === 3, `weekly A: stale window appended no ghost (bars=${bars.length})`);
  assert(bars.find((b) => b.d === '2026-11-19') === undefined, 'weekly A: no 11-19 interior ghost');
  assert(bars.find((b) => b.d === '2026-11-20')?.c === 45, 'weekly A: stored final not reverted');
  assert(bars[bars.length - 1].d === '2026-11-27', 'weekly A: tip unchanged');

  // --- Weekly B: missed-close heal ------------------------------------
  await db.doc(W_2026).set({
    bars: [
      mkBar('2026-11-13', 40, { barStatus: 1 }),
      mkBar('2026-11-19', 44, { barStatus: 0 }), // interim left by missed Friday merge
      mkBar('2026-11-27', 50, { barStatus: 0 }),
    ],
  });
  await mergeWeeklyCompactWindowIntoShards({
    symbol: SYMBOL, endpoint: W_ENDPOINT,
    storageBars: [sBar('2026-11-20', 46), sBar('2026-11-27', 52)],
  });
  bars = await getBars(W_2026);
  assert(bars.length === 3, `weekly B: healed in place (bars=${bars.length})`);
  assert(bars.find((b) => b.d === '2026-11-19') === undefined, 'weekly B: interim replaced');
  assert(bars.find((b) => b.d === '2026-11-20')?.c === 46, 'weekly B: final landed');

  // --- Weekly C: straddle sweep with non-empty new-year shard ---------
  await db.doc(W_2025).set({
    bars: [
      mkBar('2025-12-19', 38, { barStatus: 1 }),
      mkBar('2025-12-26', 40, { barStatus: 1 }),
      mkBar('2025-12-31', 42, { barStatus: 0 }), // interim of straddle week 12-29..01-02
    ],
  });
  await db.doc(W_2026).set({ bars: [mkBar('2026-01-09', 44, { barStatus: 0 })] });
  await mergeWeeklyCompactWindowIntoShards({
    symbol: SYMBOL, endpoint: W_ENDPOINT,
    storageBars: [sBar('2026-01-02', 43), sBar('2026-01-09', 45)],
  });
  const prior = await getBars(W_2025);
  assert(prior.map((b) => b.d).join(',') === '2025-12-19,2025-12-26',
    `weekly C: prior-shard straddle interim swept (${prior.map((b) => b.d).join(',')})`);
  const cur = await getBars(W_2026);
  assert(cur.map((b) => b.d).join(',') === '2026-01-02,2026-01-09',
    `weekly C: straddle final written (${cur.map((b) => b.d).join(',')})`);

  // --- Weekly D: reverse straddle — stale replay must not resurrect -------
  // State after C: 2026 shard holds 2026-01-02 for week 2025-12-29; the 2025
  // shard's same-week interim was swept. A stale window replaying a
  // prior-year-dated bar of that week must be skipped, not re-appended.
  await mergeWeeklyCompactWindowIntoShards({
    symbol: SYMBOL, endpoint: W_ENDPOINT,
    storageBars: [sBar('2025-12-26', 40), sBar('2025-12-30', 41)],
  });
  const priorAfter = await getBars(W_2025);
  assert(priorAfter.map((b) => b.d).join(',') === '2025-12-19,2025-12-26',
    `weekly D: stale straddle replay did not resurrect prior-shard bar (${priorAfter.map((b) => b.d).join(',')})`);

  // --- Monthly A: stale-window revert guard ----------------------------
  await db.doc(M_ALL).set({
    bars: [
      mkBar('2026-04-30', 38, { barStatus: 1 }),
      mkBar('2026-05-29', 42, { barStatus: 1 }),
      mkBar('2026-06-30', 47, { barStatus: 1 }),
      mkBar('2026-07-31', 50, { barStatus: 0 }),
    ],
  });
  await mergeMonthlyCompactWindowIntoAllDocs({
    symbol: SYMBOL, endpoint: M_ENDPOINT,
    storageBars: [sBar('2026-05-15', 41), sBar('2026-06-15', 46)],
  });
  let mbars = await getBars(M_ALL);
  assert(mbars.length === 4, `monthly A: no stale reinsert (bars=${mbars.length})`);
  assert(mbars.find((b) => b.d === '2026-05-29')?.c === 42, 'monthly A: May final intact');
  assert(mbars.find((b) => b.d === '2026-06-30')?.c === 47, 'monthly A: June final intact');
  assert(mbars.find((b) => b.d === '2026-06-15') === undefined, 'monthly A: interim snapshot not written');

  // --- Monthly B: missed-close heal ------------------------------------
  await db.doc(M_ALL).set({
    bars: [
      mkBar('2026-05-29', 42, { barStatus: 1 }),
      mkBar('2026-06-29', 46, { barStatus: 0 }), // interim left by missed month-end merge
      mkBar('2026-07-31', 50, { barStatus: 0 }),
    ],
  });
  await mergeMonthlyCompactWindowIntoAllDocs({
    symbol: SYMBOL, endpoint: M_ENDPOINT,
    storageBars: [sBar('2026-06-30', 47), sBar('2026-07-31', 52)],
  });
  mbars = await getBars(M_ALL);
  assert(mbars.find((b) => b.d === '2026-06-29') === undefined, 'monthly B: interim replaced');
  assert(mbars.find((b) => b.d === '2026-06-30')?.c === 47, 'monthly B: June final landed');
  assert(mbars.find((b) => b.d === '2026-07-31')?.c === 52, 'monthly B: tip refreshed');

  await cleanup();
  if (failures.length > 0) {
    console.error(`\n=== ${failures.length} check(s) failed ===`);
    process.exit(1);
  }
  console.log('\n=== All verification checks passed ===');
}

main().catch(async (e) => {
  console.error('Script failed:', e);
  await cleanup().catch(() => undefined);
  process.exit(1);
});
