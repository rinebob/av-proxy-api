// Regression tests for Task #272 — W/M merge ghost bars.
// A merge running with a stale compact window appended a bar behind the
// stored tip; sort() buried it mid-tail where nothing ever revisits it —
// permanent ghost (prod census: 38 weekly same-week anomalies). Inverse
// variant: a missed Friday merge leaves the prior week's interim bar
// unfinalized forever because only the window's last bar was written.
// Monthly's last-2 rewrite had no staleness check — a stale window
// reverted finalized months back to interim snapshots.
//
// Fix: per-period dedupe + "write only if incoming date >= newest stored
// date for that period" — a stale snapshot can never overwrite or append
// behind the tip; weekly now also processes the last-2 window bars so a
// missed period close heals on the next merge; cross-shard same-week
// sweep runs whenever a straddle-week bar lands in a new-year shard.
//
// Seams under test (public entry points only):
//   mergeWeeklyCompactWindowIntoShards, mergeMonthlyCompactWindowIntoAllDocs.

// --- Mocks -------------------------------------------------------------

const store = new Map<string, any>();
const refs = new Map<string, any>();

const clone = (v: any) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function applyWrite(path: string, data: any, merge?: boolean) {
  const cur = store.get(path) ?? {};
  store.set(path, merge ? { ...cur, ...clone(data) } : clone(data));
}

function makeDocRef(path: string) {
  return {
    __path: path,
    get: jest.fn(async () => ({
      exists: store.has(path),
      data: () => clone(store.get(path)),
      get: (field: string) => clone(store.get(path))?.[field],
    })),
    set: jest.fn(async (data: any, opts?: any) => {
      applyWrite(path, data, !!opts?.merge);
    }),
    update: jest.fn(async (data: any) => applyWrite(path, data, true)),
  };
}

const mockDbDoc = jest.fn((path: string) => {
  if (!refs.has(path)) refs.set(path, makeDocRef(path));
  return refs.get(path);
});

function makeBatch() {
  const ops: Array<{ path: string; data: any; merge?: boolean }> = [];
  return {
    set: jest.fn((ref: any, data: any, opts?: any) => {
      ops.push({ path: ref.__path, data, merge: !!opts?.merge });
    }),
    commit: jest.fn(async () => {
      for (const op of ops) applyWrite(op.path, op.data, op.merge);
    }),
  };
}

jest.mock('../../../../src/firebase-admin-init', () => ({
  db: {
    doc: (path: string) => mockDbDoc(path),
    collection: (path: string) => ({
      doc: (id: string) => mockDbDoc(`${path}/${id}`),
      get: jest.fn(async () => ({ empty: true, docs: [] })),
    }),
    batch: jest.fn(() => makeBatch()),
  },
}));

// --- Imports after mocks ------------------------------------------------

import { AlphaVantageEndpoint } from '@shared/alpha-vantage';
import type { CompactBar } from '@shared/alpha-vantage';
import { FirestoreCollection } from '@shared/firestore';
import {
  getSymbolTimeSeriesYearDocPath,
  getSymbolTimeSeriesAllDocPath,
} from '../../../../src/v2/common/firestore/firestore-paths';
import { ApiProvider } from '@shared/core';
import { mergeWeeklyCompactWindowIntoShards } from '../../../../src/v2/alpha-vantage/firestore/av-weekly-bar.writer';
import { mergeMonthlyCompactWindowIntoAllDocs } from '../../../../src/v2/alpha-vantage/firestore/av-monthly-bar.writer';

// --- Helpers -------------------------------------------------------------

const SYM = 'TEST';
const VENDOR = ApiProvider.ALPHA_VANTAGE;

const weeklyPath = (year: number) =>
  getSymbolTimeSeriesYearDocPath(SYM, AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED, VENDOR, year);
const monthlyPath = () =>
  getSymbolTimeSeriesAllDocPath(SYM, AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED, VENDOR);

function bar(d: string, c: number, extra: Partial<CompactBar> = {}) {
  return { t: Date.parse(`${d}T00:00:00Z`), d, o: c, h: c, l: c, c, v: 1000, ...extra };
}
function storageBar(date: string, close: number) {
  return { date, open: close, high: close, low: close, close, volume: 1000 };
}

function seedSymbolDoc(splitHistory: Array<{ date: string; factor: number }> = []) {
  store.set(`${FirestoreCollection.SYMBOL_DATA}/${SYM}`, { splitHistory });
}

function getBars(path: string): any[] {
  return store.get(path)?.bars ?? [];
}

beforeEach(() => {
  store.clear();
  refs.clear();
  jest.clearAllMocks();
});

// --- Weekly merge --------------------------------------------------------

describe('mergeWeeklyCompactWindowIntoShards — ghost bars', () => {
  it('does not append behind the tip when the compact window is stale', async () => {
    // Prod signature: stored tip is week-of-11-27 interim; a merge arrives
    // with a window fetched earlier (latest = 11-19 Thursday interim of the
    // prior week). Old code: sameWeek fails -> push -> sort buries it at -2.
    seedSymbolDoc();
    store.set(weeklyPath(2026), {
      bars: [
        bar('2026-11-13', 40, { barStatus: 1 }),
        bar('2026-11-20', 45, { barStatus: 1 }),
        bar('2026-11-27', 50, { barStatus: 0 }),
      ],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-11-13', 40), storageBar('2026-11-19', 44)],
    });

    const bars = getBars(weeklyPath(2026));
    expect(bars.length).toBe(3);                                  // no ghost appended
    expect(bars.map((b) => b.d)).toEqual(['2026-11-13', '2026-11-20', '2026-11-27']);
    expect(bars.find((b) => b.d === '2026-11-20').c).toBe(45);    // final not reverted to interim
    expect(bars[bars.length - 1].d).toBe('2026-11-27');
  });

  it('overwrites the same-week tip on a same-day re-merge (interim refresh)', async () => {
    seedSymbolDoc();
    store.set(weeklyPath(2026), {
      bars: [bar('2026-11-20', 45, { barStatus: 1 }), bar('2026-11-27', 50, { barStatus: 0 })],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-11-20', 45), storageBar('2026-11-27', 55)],
    });

    const bars = getBars(weeklyPath(2026));
    expect(bars.length).toBe(2);
    expect(bars.find((b) => b.d === '2026-11-27').c).toBe(55);
  });

  it('finalizes a prior week left interim by a missed Friday merge', async () => {
    // Inverse-variant ghost: the last merge of week 11-16..20 ran Thursday —
    // stored 11-19 interim forever. Next window carries the 11-20 final;
    // the writer must replace the same-week interim with it.
    seedSymbolDoc();
    store.set(weeklyPath(2026), {
      bars: [
        bar('2026-11-13', 40, { barStatus: 1 }),
        bar('2026-11-19', 44, { barStatus: 0 }),   // Thursday interim, week never finalized
        bar('2026-11-27', 50, { barStatus: 0 }),
      ],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-11-20', 46), storageBar('2026-11-27', 52)],
    });

    const bars = getBars(weeklyPath(2026));
    expect(bars.length).toBe(3);                                  // healed in place, not appended
    expect(bars.find((b) => b.d === '2026-11-19')).toBeUndefined();
    expect(bars.find((b) => b.d === '2026-11-20').c).toBe(46);
    expect(bars.find((b) => b.d === '2026-11-27').c).toBe(52);
  });

  it('appends the new week when the window advances', async () => {
    seedSymbolDoc();
    store.set(weeklyPath(2026), {
      bars: [bar('2026-11-20', 45, { barStatus: 1 }), bar('2026-11-27', 50, { barStatus: 0 })],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-11-27', 50), storageBar('2026-12-04', 53)],
    });

    const bars = getBars(weeklyPath(2026));
    expect(bars.length).toBe(3);
    expect(bars[bars.length - 1].d).toBe('2026-12-04');
  });

  it('removes the prior-year same-week bar when a straddle week lands in the new-year shard', async () => {
    // Week Mon 2025-12-29 .. Fri 2026-01-02 spans the year boundary. A
    // Wednesday merge wrote the interim 2025-12-31 into the 2025 shard; the
    // Friday merge writes 2026-01-02 into the 2026 shard. The same-week
    // interim in the prior-year shard must be swept even when the new-year
    // shard already holds bars (old code only popped on an empty shard).
    seedSymbolDoc();
    store.set(weeklyPath(2025), {
      bars: [bar('2025-12-19', 38, { barStatus: 1 }), bar('2025-12-26', 40, { barStatus: 1 }), bar('2025-12-31', 42, { barStatus: 0 })],
    });
    store.set(weeklyPath(2026), {
      bars: [bar('2026-01-09', 44, { barStatus: 0 })],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-01-02', 43), storageBar('2026-01-09', 45)],
    });

    const prior = getBars(weeklyPath(2025));
    expect(prior.map((b) => b.d)).toEqual(['2025-12-19', '2025-12-26']); // straddle interim swept
    const cur = getBars(weeklyPath(2026));
    expect(cur.map((b) => b.d)).toEqual(['2026-01-02', '2026-01-09']);   // gap-fill + tip refresh
  });

  it('displaces EVERY stored bar in the incoming bar\'s week (multi-dup collapse)', async () => {
    // The literal prod ghost shape: two bars in one week (final + stale
    // interim sibling). A fresh incoming bar for that week must replace
    // BOTH — the dedupe displaces all same-week stored bars, not just one.
    seedSymbolDoc();
    store.set(weeklyPath(2026), {
      bars: [
        bar('2026-11-13', 40, { barStatus: 1 }),
        bar('2026-11-20', 45, { barStatus: 1 }),
        bar('2026-11-20', 44.8, {}),            // ghost sibling, same week + same date
        bar('2026-11-27', 50, { barStatus: 0 }),
      ],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-11-20', 46), storageBar('2026-11-27', 52)],
    });

    const bars = getBars(weeklyPath(2026));
    expect(bars.filter((b) => b.d === '2026-11-20').length).toBe(1); // dup collapsed
    expect(bars.find((b) => b.d === '2026-11-20').c).toBe(46);
    expect(bars.length).toBe(3);
  });

  it('skips a stale prior-year replay of a straddle week the newer shard already owns', async () => {
    // Reverse straddle (cross-shard resurrection guard): week 2025-12-29
    // closed as 2026-01-02 in the 2026 shard and the 2025 remnant was
    // swept. A fully-stale window replaying a prior-year-dated interim of
    // that same week must NOT re-append into the 2025 shard — the newer
    // shard is authoritative for a straddle week.
    seedSymbolDoc();
    store.set(weeklyPath(2025), {
      bars: [bar('2025-12-19', 38, { barStatus: 1 }), bar('2025-12-26', 40, { barStatus: 1 })],
    });
    store.set(weeklyPath(2026), {
      bars: [bar('2026-01-02', 43, { barStatus: 1 }), bar('2026-01-09', 44, { barStatus: 0 })],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2025-12-26', 40), storageBar('2025-12-30', 41)],
    });

    expect(getBars(weeklyPath(2025)).map((b) => b.d)).toEqual(['2025-12-19', '2025-12-26']);
    expect(getBars(weeklyPath(2026)).map((b) => b.d)).toEqual(['2026-01-02', '2026-01-09']);
  });

  it('still writes a straddle-week interim into the prior-year shard when the newer shard lacks the week', async () => {
    // Same boundary, opposite timing: mid-week, before the next-year final
    // exists, a prior-year-dated interim is the legitimate placement —
    // the forward sweep will remove it when the week's final lands.
    seedSymbolDoc();
    store.set(weeklyPath(2025), {
      bars: [bar('2025-12-19', 38, { barStatus: 1 }), bar('2025-12-26', 40, { barStatus: 1 })],
    });
    store.set(weeklyPath(2026), {
      bars: [bar('2026-01-09', 44, { barStatus: 0 })], // week 01-05, not the straddle week
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2025-12-26', 40), storageBar('2025-12-31', 42)],
    });

    expect(getBars(weeklyPath(2025)).map((b) => b.d)).toEqual(['2025-12-19', '2025-12-26', '2025-12-31']);
  });

  it('preserves a stored sc marker when a same-week dedupe displaces the marker-bearing bar', async () => {
    seedSymbolDoc([{ date: '2026-11-16', factor: 2 }]);
    store.set(weeklyPath(2026), {
      appliedSplits: ['2026-11-16'],
      bars: [
        bar('2026-11-13', 40, { barStatus: 1 }),
        bar('2026-11-19', 44, { barStatus: 0, sc: 2 }), // interim carries the marker
        bar('2026-11-27', 50, { barStatus: 0 }),
      ],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-11-20', 46), storageBar('2026-11-27', 52)],
    });

    const bars = getBars(weeklyPath(2026));
    expect(bars.find((b) => b.d === '2026-11-20').sc).toBe(2); // marker carried to the rewritten bar
  });
});

// --- Monthly merge -------------------------------------------------------

describe('mergeMonthlyCompactWindowIntoAllDocs — ghost bars', () => {
  it('does not revert finalized months to interim snapshots on a stale window', async () => {
    // Stored tip is July interim; a stale window's last-2 are mid-month
    // snapshots of May/June. Old code monthKey-deleted the stored finals
    // and reinserted the stale interim values.
    seedSymbolDoc();
    store.set(monthlyPath(), {
      bars: [
        bar('2026-04-30', 38, { barStatus: 1 }),
        bar('2026-05-29', 42, { barStatus: 1 }),
        bar('2026-06-30', 47, { barStatus: 1 }),
        bar('2026-07-31', 50, { barStatus: 0 }),
      ],
    });

    await mergeMonthlyCompactWindowIntoAllDocs({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED,
      storageBars: [storageBar('2026-05-15', 41), storageBar('2026-06-15', 46)],
    });

    const bars = getBars(monthlyPath());
    expect(bars.length).toBe(4);
    expect(bars.find((b) => b.d === '2026-05-29').c).toBe(42); // finals intact
    expect(bars.find((b) => b.d === '2026-06-30').c).toBe(47);
    expect(bars.find((b) => b.d === '2026-05-15')).toBeUndefined(); // no stale reinsert
    expect(bars.find((b) => b.d === '2026-06-15')).toBeUndefined();
  });

  it('still finalizes the prior month and advances the interim tip on a fresh window', async () => {
    seedSymbolDoc();
    store.set(monthlyPath(), {
      bars: [
        bar('2026-05-29', 42, { barStatus: 1 }),
        bar('2026-06-29', 46, { barStatus: 0 }), // interim left by a missed month-end merge
        bar('2026-07-31', 50, { barStatus: 0 }),
      ],
    });

    await mergeMonthlyCompactWindowIntoAllDocs({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED,
      storageBars: [storageBar('2026-06-30', 47), storageBar('2026-07-31', 52)],
    });

    const bars = getBars(monthlyPath());
    expect(bars.length).toBe(3);
    expect(bars.find((b) => b.d === '2026-06-29')).toBeUndefined();
    expect(bars.find((b) => b.d === '2026-06-30').c).toBe(47); // healed to final
    expect(bars.find((b) => b.d === '2026-07-31').c).toBe(52);
  });
});
