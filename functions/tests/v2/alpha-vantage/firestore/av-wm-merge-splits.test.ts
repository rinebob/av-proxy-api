// Regression tests for Task #271 — W/M merge writers re-applied split
// adjustments on every compact run, decaying pre-split bars toward zero
// (monthly: ~362 symbols; weekly: ~16 current-year shards in prod).
//
// The fix: each W/M bars doc tracks `appliedSplits` (YYYY-MM-DD dates the
// doc's stored values already reflect). Merge applies each unapplied split
// exactly once via applyNewSplitToStoredBars — the backwards pass is never
// re-run over stored bars; backfill seeds the set.
//
// Seams under test (public entry points only):
//   mergeWeeklyCompactWindowIntoShards, mergeMonthlyCompactWindowIntoAllDocs,
//   saveAvTimeSeriesData.

// --- Mocks -------------------------------------------------------------

const store = new Map<string, any>();
const refs = new Map<string, any>();

// Firestore hands writers a deserialized copy — clone on both write and
// read so in-place mutations can't bypass ref.set (mock fidelity).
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

import { AlphaVantageEndpoint, TimeSeriesInterval } from '@shared/alpha-vantage';
import type { CompactBar } from '@shared/alpha-vantage';
import { FirestoreCollection } from '@shared/firestore';
import {
  getSymbolTimeSeriesYearDocPath,
  getSymbolTimeSeriesAllDocPath,
} from '../../../../src/v2/common/firestore/firestore-paths';
import { ApiProvider } from '@shared/core';
import { mergeWeeklyCompactWindowIntoShards } from '../../../../src/v2/alpha-vantage/firestore/av-weekly-bar.writer';
import { mergeMonthlyCompactWindowIntoAllDocs } from '../../../../src/v2/alpha-vantage/firestore/av-monthly-bar.writer';
import { saveAvTimeSeriesData } from '../../../../src/v2/alpha-vantage/firestore/av-time-series.writer';

// --- Helpers -------------------------------------------------------------

const SYM = 'TEST';
const VENDOR = ApiProvider.ALPHA_VANTAGE;

const weeklyPath = (year: number) =>
  getSymbolTimeSeriesYearDocPath(SYM, AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED, VENDOR, year);
const monthlyPath = () =>
  getSymbolTimeSeriesAllDocPath(SYM, AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED, VENDOR);
const dailyPath = (year: number) =>
  getSymbolTimeSeriesYearDocPath(SYM, AlphaVantageEndpoint.TIME_SERIES_DAILY_ADJUSTED, VENDOR, year);

function bar(d: string, c: number, extra: Partial<CompactBar> = {}) {
  return { t: Date.parse(`${d}T00:00:00Z`), d, o: c, h: c, l: c, c, v: 1000, ...extra };
}
function storageBar(date: string, close: number) {
  return { date, open: close, high: close, low: close, close, volume: 1000 };
}

function seedSymbolDoc(splitHistory: Array<{ date: string; factor: number }>) {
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

describe('mergeWeeklyCompactWindowIntoShards — idempotent split application', () => {
  it('does NOT re-divide already-adjusted bars when the doc predates appliedSplits tracking', async () => {
    // Deployed-doc shape: backfilled + merge-injected bars carry the sc marker
    // but no `appliedSplits` field exists yet.
    seedSymbolDoc([{ date: '2026-06-15', factor: 2 }]);
    store.set(weeklyPath(2026), {
      bars: [
        bar('2026-06-05', 50),            // pre-split, already ÷2 (raw 100)
        bar('2026-06-12', 48),            // pre-split, already ÷2
        bar('2026-06-19', 52, { sc: 2 }), // boundary bar, marker retained
        bar('2026-06-26', 55),
      ],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-07-03', 56)],
    });

    const bars = getBars(weeklyPath(2026));
    expect(bars.find((b) => b.d === '2026-06-05').c).toBe(50);
    expect(bars.find((b) => b.d === '2026-06-12').c).toBe(48);
    expect(store.get(weeklyPath(2026)).appliedSplits).toEqual(['2026-06-15']);
    expect(bars[bars.length - 1].d).toBe('2026-07-03'); // new week appended
  });

  it('applies a newly-arriving split exactly once, then never again', async () => {
    // Symbol backfilled before the split existed: stored bars on raw basis,
    // no markers. splitHistory gains the split afterwards (sync-splits).
    seedSymbolDoc([{ date: '2026-06-15', factor: 2 }]);
    store.set(weeklyPath(2026), {
      appliedSplits: [],
      bars: [
        bar('2026-06-05', 100),
        bar('2026-06-12', 96),
        bar('2026-06-19', 52),
        bar('2026-06-26', 55),
      ],
    });

    const args = {
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-06-26', 55)], // same week → overwrite tip
    };

    await mergeWeeklyCompactWindowIntoShards(args);
    let bars = getBars(weeklyPath(2026));
    expect(bars.find((b) => b.d === '2026-06-05').c).toBe(50);   // ÷2 applied
    expect(bars.find((b) => b.d === '2026-06-12').c).toBe(48);
    expect(bars.find((b) => b.d === '2026-06-19').c).toBe(52);   // post-split untouched
    expect(store.get(weeklyPath(2026)).appliedSplits).toEqual(['2026-06-15']);

    // Second run — same inputs: nothing may change.
    await mergeWeeklyCompactWindowIntoShards(args);
    bars = getBars(weeklyPath(2026));
    expect(bars.find((b) => b.d === '2026-06-05').c).toBe(50);
    expect(bars.find((b) => b.d === '2026-06-12').c).toBe(48);
  });

  it('marks a split older than the doc range applied without touching bars', async () => {
    seedSymbolDoc([{ date: '2020-05-01', factor: 3 }]);
    store.set(weeklyPath(2026), {
      bars: [bar('2026-06-26', 55), bar('2026-07-03', 56)],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-07-03', 56)],
    });

    const bars = getBars(weeklyPath(2026));
    expect(bars.find((b) => b.d === '2026-06-26').c).toBe(55);
    expect(store.get(weeklyPath(2026)).appliedSplits).toEqual(['2020-05-01']);
    expect(bars.every((b) => b.sc == null)).toBe(true); // no marker injected
  });

  it('keeps the sc marker when the same-week overwrite replaces the marker-bearing bar', async () => {
    // Deployed-doc shape where the retained marker sits on the trailing
    // (split-containing) bar — the bar a same-week compact rewrite replaces.
    // If the marker is lost before the split check, the already-applied
    // split re-divides every pre-split bar one more time.
    seedSymbolDoc([{ date: '2026-06-15', factor: 2 }]);
    store.set(weeklyPath(2026), {
      bars: [
        bar('2026-06-05', 50),            // pre-split, already ÷2
        bar('2026-06-12', 48),
        bar('2026-06-19', 52, { sc: 2 }), // boundary bar IS the tip being overwritten
      ],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-06-19', 53)], // same week → overwrite tip
    });

    const bars = getBars(weeklyPath(2026));
    expect(bars.find((b) => b.d === '2026-06-05').c).toBe(50);  // NOT ÷2 again
    expect(bars.find((b) => b.d === '2026-06-12').c).toBe(48);
    expect(bars.find((b) => b.d === '2026-06-19').sc).toBe(2);  // marker carried
    expect(store.get(weeklyPath(2026)).appliedSplits).toEqual(['2026-06-15']);
  });

  it('does not record a future split (date after the last bar) as applied', async () => {
    seedSymbolDoc([{ date: '2026-12-31', factor: 2 }]);
    store.set(weeklyPath(2026), {
      bars: [bar('2026-07-03', 56)],
    });

    await mergeWeeklyCompactWindowIntoShards({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      storageBars: [storageBar('2026-07-10', 57)],
    });

    expect(store.get(weeklyPath(2026)).appliedSplits).toEqual([]);
  });
});

// --- Monthly merge -------------------------------------------------------

describe('mergeMonthlyCompactWindowIntoAllDocs — idempotent split application', () => {
  it('does NOT re-divide already-adjusted bars on repeat runs', async () => {
    seedSymbolDoc([{ date: '2026-06-15', factor: 2 }]);
    store.set(monthlyPath(), {
      bars: [
        bar('2026-04-30', 40),            // pre-split, already ÷2
        bar('2026-05-29', 42),
        bar('2026-06-30', 50, { sc: 2 }), // boundary bar, marker retained
        bar('2026-07-31', 55),
      ],
    });

    await mergeMonthlyCompactWindowIntoAllDocs({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED,
      storageBars: [storageBar('2026-07-31', 55), storageBar('2026-08-31', 58)],
    });

    const bars = getBars(monthlyPath());
    expect(bars.find((b) => b.d === '2026-04-30').c).toBe(40);
    expect(bars.find((b) => b.d === '2026-05-29').c).toBe(42);
    expect(store.get(monthlyPath()).appliedSplits).toEqual(['2026-06-15']);
  });

  it('keeps the sc marker when the rewritten tip is the marker-bearing bar', async () => {
    // Same residual class as weekly: the window rewrite deletes the marker-
    // bearing bar before the split check; the displaced bar's sc must be
    // carried into the replacement.
    seedSymbolDoc([{ date: '2026-07-06', factor: 2 }]);
    store.set(monthlyPath(), {
      bars: [
        bar('2026-04-30', 40),            // pre-split, already ÷2
        bar('2026-05-29', 42),
        bar('2026-06-30', 44),
        bar('2026-07-31', 55, { sc: 2 }), // boundary bar IS the rewritten tip
      ],
    });

    await mergeMonthlyCompactWindowIntoAllDocs({
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED,
      storageBars: [storageBar('2026-07-31', 56), storageBar('2026-08-31', 58)],
    });

    const bars = getBars(monthlyPath());
    expect(bars.find((b) => b.d === '2026-04-30').c).toBe(40);  // NOT ÷2 again
    expect(bars.find((b) => b.d === '2026-07-31').sc).toBe(2);  // marker carried
    expect(store.get(monthlyPath()).appliedSplits).toEqual(['2026-07-06']);
  });

  it('applies a newly-arriving split exactly once', async () => {
    seedSymbolDoc([{ date: '2026-06-15', factor: 2 }]);
    store.set(monthlyPath(), {
      appliedSplits: [],
      bars: [
        bar('2026-04-30', 80),
        bar('2026-05-29', 84),
        bar('2026-06-30', 50),
        bar('2026-07-31', 55),
      ],
    });

    const args = {
      symbol: SYM,
      endpoint: AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED,
      storageBars: [storageBar('2026-07-31', 55), storageBar('2026-08-31', 58)],
    };

    await mergeMonthlyCompactWindowIntoAllDocs(args);
    let bars = getBars(monthlyPath());
    expect(bars.find((b) => b.d === '2026-04-30').c).toBe(40); // ÷2
    expect(bars.find((b) => b.d === '2026-05-29').c).toBe(42);

    await mergeMonthlyCompactWindowIntoAllDocs(args);
    bars = getBars(monthlyPath());
    expect(bars.find((b) => b.d === '2026-04-30').c).toBe(40); // unchanged
  });
});

// --- Backfill seeding ----------------------------------------------------

describe('saveAvTimeSeriesData — seeds appliedSplits on written docs', () => {
  it('weekly: stamps injected split dates on every written shard', async () => {
    seedSymbolDoc([{ date: '2025-06-16', factor: 2 }]);
    const data = [
      // Two weekly bars around a 2:1 split (period-end labels, raw basis).
      { date: '2025-06-13', open: 100, high: 100, low: 100, close: 100, volume: 1 },
      { date: '2025-06-20', open: 50, high: 50, low: 50, close: 50, volume: 1 },
      { date: '2026-01-02', open: 55, high: 55, low: 55, close: 55, volume: 1 },
    ];

    await saveAvTimeSeriesData(
      data,
      SYM,
      AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      TimeSeriesInterval.WEEKLY,
    );

    const y2025 = getBars(weeklyPath(2025));
    expect(y2025.find((b) => b.d === '2025-06-13').c).toBe(50); // ÷2 by pass
    expect(store.get(weeklyPath(2025)).appliedSplits).toEqual(['2025-06-16']);
    // The 2026 shard is entirely post-split — the split is still "accounted for".
    expect(store.get(weeklyPath(2026)).appliedSplits).toEqual(['2025-06-16']);
  });

  it('daily: records split dates from provider sc markers on every shard', async () => {
    const data = [
      { date: '2025-06-13', open: 100, high: 100, low: 100, close: 100, volume: 1 },
      { date: '2025-06-16', open: 50, high: 50, low: 50, close: 50, volume: 1, splitCoefficient: 2 },
      { date: '2026-01-02', open: 55, high: 55, low: 55, close: 55, volume: 1 },
    ];

    await saveAvTimeSeriesData(
      data,
      SYM,
      AlphaVantageEndpoint.TIME_SERIES_DAILY_ADJUSTED,
      TimeSeriesInterval.DAILY,
    );

    expect(getBars(dailyPath(2025)).find((b) => b.d === '2025-06-13').c).toBe(50);
    expect(store.get(dailyPath(2025)).appliedSplits).toEqual(['2025-06-16']);
    expect(store.get(dailyPath(2026)).appliedSplits).toEqual(['2025-06-16']);
  });
});
