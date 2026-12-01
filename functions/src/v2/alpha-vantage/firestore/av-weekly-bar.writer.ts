import { db } from '../../../firebase-admin-init';
import { Timestamp } from 'firebase-admin/firestore';

import { AlphaVantageEndpoint, TimeSeriesInterval } from '@shared/alpha-vantage';
import { ApiProvider } from '@shared/core';
import { FirestoreCollection } from '@shared/firestore';
import type { CompactBar } from '@shared/alpha-vantage';

import {
  getSymbolTimeSeriesYearDocPath,
  getYearFromEpochMillis,
} from '../../common/firestore/firestore-paths';
import { nextTradingDay, isoWeek, weekStart } from '../../common/bar-status/bar-status.service';
import { applyPendingSplitsToStoredBars, barDateOf } from '../logic/split-math';
import { computeDowFromDateString, formatEtDateTime, todayEtDate } from './av-firestore-utils';
import { bumpTimeSeriesTopLevelMetadata } from './av-metadata.writer';

/**
 * Upserts a single weekly bar (YYYY-MM-DD) into the WEEKLY year-sharded doc.
 * - Merges, sorts ascending, updates aggregates, and bumps parent metadata
 *
 * @deprecated Use `mergeWeeklyCompactWindowIntoShards()` for weekly compact flows instead.
 * This helper is retained for legacy callers that still perform per-bar weekly upserts.
 *
 * @param options.symbol Stock symbol
 * @param options.date ISO date (UTC week anchor)
 * @param options.patch Partial CompactBar numeric fields to merge
 * @param options.endpoint Defaults to TIME_SERIES_WEEKLY_ADJUSTED
 * @returns Promise that resolves on success
 */
export async function upsertAvWeeklyBar(options: {
  symbol: string;
  date: string; // YYYY-MM-DD (UTC day)
  patch: Partial<CompactBar>;
  endpoint?: AlphaVantageEndpoint; // defaults to WEEKLY_ADJUSTED
}): Promise<void> {
  const { symbol, date, patch, endpoint = AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED } = options;
  const vendor = ApiProvider.ALPHA_VANTAGE;
  const t = new Date(`${date}T00:00:00.000Z`).getTime();
  const y = getYearFromEpochMillis(t);
  const yearDocPath = getSymbolTimeSeriesYearDocPath(symbol, endpoint, vendor, y);
  const yearRef = db.doc(yearDocPath);
  const snap = await yearRef.get();
  const bars: CompactBar[] = snap.exists ? (snap.get('bars') ?? []) : [];

  const idx = bars.findIndex((b) => b.t === t);
  if (idx >= 0) {
    const existing = bars[idx];
    const patchBar = {
      o: Number(patch.o ?? existing.o ?? 0),
      h: Number(patch.h ?? existing.h ?? patch.o ?? 0),
      l: Number(patch.l ?? existing.l ?? patch.o ?? 0),
      c: Number(patch.c ?? existing.c ?? 0),
      v: Number(patch.v ?? existing.v ?? 0),
      ac: patch.ac != null ? Number(patch.ac) : (existing.ac != null ? Number(existing.ac) : undefined),
      dv: patch.dv != null ? Number(patch.dv) : (existing.dv != null ? Number(existing.dv) : undefined),
      sc: patch.sc != null ? Number(patch.sc) : (existing.sc != null ? Number(existing.sc) : undefined),
      dow: computeDowFromDateString(new Date(t).toISOString().slice(0, 10)),
    } as Partial<CompactBar> & { o: number; h: number; l: number; c: number; v: number; ac: number; dv: number; sc: number };
    bars[idx] = { ...existing, ...patchBar } as CompactBar;
  } else {
    const newBar: CompactBar = {
      t,
      d: new Date(t).toISOString().slice(0, 10),
      dow: computeDowFromDateString(new Date(t).toISOString().slice(0, 10)),
      o: Number(patch.o ?? 0),
      h: Number(patch.h ?? (patch.o ?? 0)),
      l: Number(patch.l ?? (patch.o ?? 0)),
      c: Number(patch.c ?? 0),
      v: Number(patch.v ?? 0),
      ac: patch.ac != null ? Number(patch.ac) : undefined,
      dv: patch.dv != null ? Number(patch.dv) : undefined,
      sc: patch.sc != null ? Number(patch.sc) : undefined,
      ic: null,
      ipc: null,
    };
    bars.push(newBar);
  }

  // Sort ascending for deterministic writes
  const latestBarW = bars[bars.length - 1] ?? null;
  const latestUtcIsoW = latestBarW?.t != null ? new Date(latestBarW.t).toISOString() : null;
  const latestEtDateTimeW = latestBarW?.t != null ? formatEtDateTime(latestBarW.t) : null;
  bars.sort((a, b) => a.t - b.t);
  await yearRef.set({
    bars,
    count: bars.length,
    firstBarTs: bars[0]?.t ?? null,
    lastBarTs: bars[bars.length - 1]?.t ?? null,
    latest: latestBarW,
    latestUtcIso: latestUtcIsoW,
    latestEtDateTime: latestEtDateTimeW,
    updatedAt: Timestamp.now(),
  }, { merge: true });

  await bumpTimeSeriesTopLevelMetadata({
    symbol,
    endpoint,
    interval: TimeSeriesInterval.WEEKLY,
    latestDate: date,
  });
}

/**
 * Canonical merge path for AV TIME_SERIES_WEEKLY_ADJUSTED compact windows.
 *
 * Semantics:
 * - Sorts the incoming weekly bars by date and processes the last 2 (the
 *   current in-progress week plus the prior week — heals a week left interim
 *   by a missed Friday merge, Task #272).
 * - Each incoming bar targets the year shard of its bar date. For its calendar
 *   week, ALL stored bars in that week are displaced (strict
 *   one-bar-per-week), but only when the incoming date is >= the newest
 *   stored date for that week — a stale compact snapshot can never overwrite
 *   newer stored data or append behind the tip (ghost-bar guard).
 * - A displaced bar's `sc` marker is carried onto the replacement so the
 *   split-application block keeps working (W/M payloads never carry sc).
 * - When the incoming bar's week straddles the year boundary (weekStart in
 *   the prior year), same-week bars in the prior-year shard are swept so the
 *   week is represented exactly once across all shards.
 * - Each touched shard is then sorted, split-adjusted (appliedSplits-gated),
 *   barStatus-stamped on the trailing bar, and persisted with aggregates.
 */
export async function mergeWeeklyCompactWindowIntoShards(options: {
  symbol: string;
  endpoint: AlphaVantageEndpoint;
  storageBars: Array<{
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    adjustedClose?: number;
    dividendAmount?: number;
    splitCoefficient?: number;
  }>;
}): Promise<void> {
  const { symbol, endpoint, storageBars } = options;
  if (!Array.isArray(storageBars) || storageBars.length === 0) {
    return;
  }

  const vendor = ApiProvider.ALPHA_VANTAGE;

  const parseDateYear = (dStr: string): number | null => {
    const ts = new Date(`${dStr}T00:00:00.000Z`).getTime();
    if (!Number.isFinite(ts)) return null;
    return getYearFromEpochMillis(ts);
  };

  // Process the last 2 bars of the compact window (current + prior week).
  // Writing only the tip left the prior week's interim bar unfinalized
  // forever when the last merge of its week ran early — the prior window
  // bar carries its final values (Task #272).
  const WINDOW_SIZE = 2;
  const sorted = [...storageBars].sort((a, b) => {
    const ta = new Date(`${a.date}T00:00:00.000Z`).getTime();
    const tb = new Date(`${b.date}T00:00:00.000Z`).getTime();
    return ta - tb;
  });
  const windowBars = sorted.slice(-WINDOW_SIZE);

  // Group incoming bars by their target year shard (a straddle-adjacent
  // window pair can span the year boundary).
  const incomingByYear = new Map<number, typeof windowBars>();
  for (const b of windowBars) {
    const y = parseDateYear(b.date);
    if (y == null) continue;
    const list = incomingByYear.get(y) ?? [];
    list.push(b);
    incomingByYear.set(y, list);
  }

  for (const [shardYear, incoming] of [...incomingByYear.entries()].sort((a, b) => a[0] - b[0])) {
    await mergeIncomingWeeklyBars({
      symbol, endpoint, vendor, shardYear, incoming,
    });
  }
}

/**
 * Inputs for one year shard's merge pass: the symbol, the time-series endpoint
 * being written, the vendor, the shard's calendar year, and that shard's slice
 * of the incoming compact window (last-2 AV bars dated in `shardYear`).
 */
interface WeeklyMergeShardArgs {
  symbol: string;
  endpoint: AlphaVantageEndpoint;
  vendor: ApiProvider;
  shardYear: number;
  incoming: Array<{
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    adjustedClose?: number;
    dividendAmount?: number;
    splitCoefficient?: number;
  }>;
}

/** Merges one shard's worth of incoming weekly bars into its year doc. */
async function mergeIncomingWeeklyBars(args: WeeklyMergeShardArgs): Promise<void> {
  const { symbol, endpoint, vendor, shardYear, incoming } = args;

  const yearDocPath = getSymbolTimeSeriesYearDocPath(symbol, endpoint, vendor, shardYear);
  const ref = db.doc(yearDocPath);
  const snap = await ref.get();
  let existingBars: CompactBar[] = snap.exists ? ((snap.get('bars') ?? []) as CompactBar[]) : [];

  // Straddle-week sweeps are collected here and run only AFTER this shard's
  // write commits — a failure between the two writes then leaves a benign
  // cross-shard dup (re-swept on the next merge of that week) instead of the
  // week existing in neither shard.
  const straddleSweeps: Array<{ year: number; wk: string }> = [];

  for (const b of incoming) {
    const t = new Date(`${b.date}T00:00:00.000Z`).getTime();
    if (!Number.isFinite(t)) continue;
    const wk = weekStart(b.date);

    // Reverse-straddle guard: when this bar's week extends into the NEXT
    // year, the next-year shard is authoritative for the week (a same-week
    // bar there is always newer-dated than any prior-year-dated bar). If it
    // already holds the week, this incoming bar is stale — skip it, or a
    // fully-stale window would resurrect the cross-shard dup the forward
    // sweep just removed (ghost-bar guard, Task #272).
    const wkEnd = new Date(`${wk}T00:00:00.000Z`);
    wkEnd.setUTCDate(wkEnd.getUTCDate() + 6); // Sunday of the week
    if (
      getYearFromEpochMillis(wkEnd.getTime()) === shardYear + 1
      && (await nextYearShardHasWeek(symbol, endpoint, vendor, shardYear + 1, wk))
    ) {
      continue;
    }

    // Displace every stored bar in this calendar week — but capture the
    // newest displaced bar first: the write only lands when the incoming
    // bar is at least as new (a stale compact snapshot must never overwrite
    // newer stored data or append behind the tip — ghost-bar guard), and
    // the newest displaced bar donates the sc marker + ac/dv provenance to
    // the replacement (an older same-week sc also survives when the newest
    // displaced bar carries none — the marker contract is "the stored
    // series remembers the split", not "the latest bar owns it").
    let newestStoredDate = '';
    let displacedSc: number | undefined;
    let displacedBar: CompactBar | undefined;
    const kept: CompactBar[] = [];
    for (const s of existingBars) {
      const sDate = barDateOf(s);
      if (sDate && weekStart(sDate) === wk) {
        if (sDate >= newestStoredDate) {
          newestStoredDate = sDate;
          displacedBar = s;
          displacedSc = s.sc != null ? Number(s.sc) : displacedSc;
        }
      } else {
        kept.push(s);
      }
    }
    if (newestStoredDate && b.date < newestStoredDate) continue; // stale snapshot
    existingBars = kept;

    const newBar: CompactBar = {
      t,
      d: b.date,
      dow: computeDowFromDateString(b.date),
      o: Number(b.open),
      h: Number(b.high),
      l: Number(b.low),
      c: Number(b.close),
      v: Number(b.volume),
      ac: b.adjustedClose != null ? Number(b.adjustedClose) : displacedBar?.ac,
      dv: b.dividendAmount != null ? Number(b.dividendAmount) : displacedBar?.dv,
      sc: b.splitCoefficient != null ? Number(b.splitCoefficient) : displacedSc,
      ic: null,
      ipc: null,
      // barStatus is deliberately NOT inherited from the displaced bar: a
      // healed interior bar must not carry a stale interim stamp — only the
      // trailing bar is stamped below.
    };
    existingBars.push(newBar);

    // Straddle-week sweep: this bar's week starts in the prior year, so a
    // same-week interim can survive in the prior-year shard. The newer-year
    // shard's bar is authoritative for the week — drop prior-shard copies
    // (deferred until after this shard's write commits; see above).
    const wkYear = getYearFromEpochMillis(new Date(`${wk}T00:00:00.000Z`).getTime());
    if (wkYear === shardYear - 1) {
      straddleSweeps.push({ year: shardYear - 1, wk });
    }
  }

  existingBars.sort((a, b) => a.t - b.t);

  // --- APPLY SPLIT ADJUSTMENTS (compact weekly cadence) ---
  // Apply each splitHistory entry this shard has not yet applied, exactly
  // once. Stored bars permanently retain sc markers; a marker on the
  // containing bar means the split is already reflected in stored values.
  // Reason: feeding already-adjusted stored bars through the backwards pass
  // re-applied every retained marker — each merge decayed pre-split history
  // further (Task #271). `appliedSplits` on the shard doc records which split
  // dates the stored values already reflect.
  // NOTE: a new split is applied only within THIS shard — prior-year shards
  // are never swept here and stay stale until the next backfill/reseed
  // (pre-existing scope; repair tracked under Topic #270).
  let appliedSplits: string[] | undefined;
  try {
    const symbolDocRef = db.doc(`${FirestoreCollection.SYMBOL_DATA}/${symbol}`);
    const symbolSnap = await symbolDocRef.get();
    const rawHistory = (symbolSnap.data()?.splitHistory ?? []) as Array<{ date: string; factor: number }>;

    appliedSplits = applyPendingSplitsToStoredBars(
      existingBars,
      rawHistory,
      snap.get('appliedSplits'),
      { logPrefix: 'mWCWIS', symbol, endpoint },
    );
  } catch (e) {
    console.warn('aFH mWCWIS splitHistory_apply_error', {
      symbol, endpoint, error: String((e as any)?.message || e),
    });
  }
  // ------------------------------------------------

  // Stamp barStatus on the trailing weekly bar after all adjustments are final.
  // POST weekly only: nextTradingDay crossing ISO week boundary → 1 (final), else 0.
  if (existingBars.length) {
    const trailing = existingBars[existingBars.length - 1];
    const trailingDate = typeof trailing.d === 'string' ? trailing.d : new Date(trailing.t).toISOString().slice(0, 10);
    const todayEt = todayEtDate();
    if (trailingDate < todayEt) {
      existingBars[existingBars.length - 1] = { ...trailing, barStatus: 1 };
    } else {
      const nextDay = nextTradingDay(trailingDate);
      existingBars[existingBars.length - 1] = { ...trailing, barStatus: isoWeek(nextDay) !== isoWeek(trailingDate) ? 1 : 0 };
    }
  }

  const latestNonPlaceholder = [...existingBars].reverse().find((bar) => {
    const o = Number(bar.o || 0), h = Number(bar.h || 0), l = Number(bar.l || 0), c = Number(bar.c || 0), v = Number(bar.v || 0);
    return o !== 0 || h !== 0 || l !== 0 || c !== 0 || v !== 0;
  }) ?? (existingBars[existingBars.length - 1] ?? null);
  const latestUtcIso = latestNonPlaceholder?.t != null ? new Date(latestNonPlaceholder.t).toISOString() : null;
  const latestEtDateTime = latestNonPlaceholder?.t != null ? formatEtDateTime(latestNonPlaceholder.t) : null;

  await ref.set({
    bars: existingBars,
    count: existingBars.length,
    firstBarTs: existingBars[0]?.t ?? null,
    lastBarTs: existingBars[existingBars.length - 1]?.t ?? null,
    latest: latestNonPlaceholder,
    latestUtcIso,
    latestEtDateTime,
    ...(appliedSplits !== undefined ? { appliedSplits } : {}),
    updatedAt: Timestamp.now(),
  }, { merge: true });

  const latestDateForMeta = typeof latestNonPlaceholder?.d === 'string' && latestNonPlaceholder.d.length >= 10
    ? latestNonPlaceholder.d
    : (latestNonPlaceholder?.t != null ? new Date(latestNonPlaceholder.t).toISOString().slice(0, 10) : null);

  if (latestDateForMeta) {
    await bumpTimeSeriesTopLevelMetadata({
      symbol,
      endpoint,
      interval: TimeSeriesInterval.WEEKLY,
      latestDate: latestDateForMeta,
    });
  }

  // Deferred straddle sweeps — run only after this shard's write committed.
  for (const s of straddleSweeps) {
    await sweepPriorYearSameWeek(symbol, endpoint, vendor, s.year, s.wk);
  }
}

/**
 * Returns true when the given year shard holds at least one bar in calendar
 * week `wk` (YYYY-MM-DD week start). Used by the reverse-straddle guard: for
 * a week spanning a year boundary, the NEXT-year shard is authoritative —
 * when it holds the week, prior-year-dated incoming bars for that week are
 * stale and must be skipped.
 */
async function nextYearShardHasWeek(
  symbol: string,
  endpoint: AlphaVantageEndpoint,
  vendor: ApiProvider,
  year: number,
  wk: string,
): Promise<boolean> {
  const snap = await db.doc(getSymbolTimeSeriesYearDocPath(symbol, endpoint, vendor, year)).get();
  if (!snap.exists) return false;
  const bars = (snap.get('bars') ?? []) as CompactBar[];
  return bars.some((s) => {
    const sDate = barDateOf(s);
    return Boolean(sDate) && weekStart(sDate) === wk;
  });
}

/**
 * Removes every stored bar belonging to `wk` (YYYY-MM-DD week start) from the
 * prior-year shard and rewrites its aggregates. Runs when a straddle-week bar
 * lands in the newer-year shard — the week is then represented solely there.
 */
async function sweepPriorYearSameWeek(
  symbol: string,
  endpoint: AlphaVantageEndpoint,
  vendor: ApiProvider,
  priorYear: number,
  wk: string,
): Promise<void> {
  const priorYearDocPath = getSymbolTimeSeriesYearDocPath(symbol, endpoint, vendor, priorYear);
  const priorRef = db.doc(priorYearDocPath);
  const priorSnap = await priorRef.get();
  if (!priorSnap.exists) return;

  const priorBars: CompactBar[] = (priorSnap.get('bars') ?? []) as CompactBar[];
  const kept = priorBars.filter((s) => {
    const sDate = barDateOf(s);
    return !sDate || weekStart(sDate) !== wk;
  });
  if (kept.length === priorBars.length) return; // no same-week bars to sweep

  console.warn('aFH mWCWIS straddle_sweep', {
    symbol, endpoint, priorYear, weekStart: wk, removed: priorBars.length - kept.length,
  });

  const latestNonPlaceholderPrior = [...kept].reverse().find((bar) => {
    const o = Number(bar.o || 0), h = Number(bar.h || 0), l = Number(bar.l || 0), c = Number(bar.c || 0), v = Number(bar.v || 0);
    return o !== 0 || h !== 0 || l !== 0 || c !== 0 || v !== 0;
  }) ?? (kept[kept.length - 1] ?? null);

  await priorRef.set({
    bars: kept,
    count: kept.length,
    firstBarTs: kept[0]?.t ?? null,
    lastBarTs: kept[kept.length - 1]?.t ?? null,
    latest: latestNonPlaceholderPrior,
    latestUtcIso: latestNonPlaceholderPrior?.t != null ? new Date(latestNonPlaceholderPrior.t).toISOString() : null,
    latestEtDateTime: latestNonPlaceholderPrior?.t != null ? formatEtDateTime(latestNonPlaceholderPrior.t) : null,
    updatedAt: Timestamp.now(),
  }, { merge: true });
}
