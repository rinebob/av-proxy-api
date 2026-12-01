import type { CompactBar } from '@shared/alpha-vantage';

/**
 * Applies a SINGLE new split event to a historical dataset.
 * Use this when the database is already adjusted up to "Yesterday" and "Today" introduces a new split.
 *
 * @param bars The full history of bars (order does not matter for correctness, but performance is better if sorted)
 * @param splitDate The date (YYYY-MM-DD) when the split became effective (Ex-Date).
 * @param splitFactor The raw split coefficient from the provider (e.g., 2.0 for a 2-for-1 split).
 * @returns A new array of bars with the adjustment applied to all bars BEFORE the splitDate.
 */
export function applyIncrementalSplit(
  bars: CompactBar[],
  splitDate: string,
  splitFactor: number
): CompactBar[] {
  // If 2:1 split (factor 2.0), price drops by half. We must multiply by 0.5.
  // Multiplier = 1 / splitFactor
  // Avoid division by zero just in case
  if (splitFactor === 0) return bars;
  
  const multiplier = 1 / splitFactor;

  return bars.map(bar => {
    // CRITICAL: Only adjust bars BEFORE the split date.
    // The split date itself (and anything after) is already at the new price level.
    if (bar.d && bar.d < splitDate) {
      return adjustBarValues(bar, multiplier);
    }
    return bar;
  });
}

/**
 * Applies ALL splits found within a raw dataset.
 * Use this for BACKFILLS or when re-processing raw data from scratch.
 *
 * Algorithm: "The Backwards Pass"
 * 1. Sort Newest -> Oldest
 * 2. Maintain cumulative multiplier (starts at 1)
 * 3. When a split is seen (sc != 1), update multiplier (multiplier /= sc)
 * 4. Apply current multiplier to the bar
 *
 * @param rawBars Raw bars from the provider (must have 'sc' field populated where applicable)
 * @returns A new array of fully adjusted bars.
 */
export function adjustHistoryForBackfill(rawBars: CompactBar[]): CompactBar[] {
  // 1. Sort Newest to Oldest
  const sorted = [...rawBars].sort((a, b) => b.t - a.t);

  let cumulativeMultiplier = 1;

  const adjusted = sorted.map(bar => {
    // Apply the CURRENT cumulative multiplier to this bar
    // (This applies all splits that happened "in the future" relative to this bar)
    const adjustedBar = adjustBarValues(bar, cumulativeMultiplier);

    // If this bar represents a split event, update the multiplier for the NEXT (older) bars.
    // Example: Today is Split Day (2.0).
    // This bar is already adjusted (it's the new price).
    // But the NEXT bar (yesterday) needs to be divided by 2.0.
    if (bar.sc !== undefined && bar.sc !== 1) {
      fixHybridSplitBar(adjustedBar, bar.sc);
      cumulativeMultiplier = cumulativeMultiplier / bar.sc;
    }
    
    // Heuristic: Detect Anomalous Lows (e.g. GOOGL 2014-04-02 Low is half of High)
    // This happens if Raw Low was already split-adjusted but others weren't.
    if (adjustedBar.h !== undefined && adjustedBar.l !== undefined) {
        if (adjustedBar.l < adjustedBar.h * 0.6) {
            // Low is < 60% of High. Very suspicious for mega-caps.
            // Check if Open/Close are reasonable (closer to High).
            const c = adjustedBar.c || 0;
            if (c > adjustedBar.h * 0.8) { // Close is high
                // Fix Low: Set to min(Open, Close)
                const o = adjustedBar.o || c;
                const newLow = Math.min(o, c);
                // console.log(`Fixed Anomalous Low: ${bar.d} ${adjustedBar.l} -> ${newLow}`);
                adjustedBar.l = newLow;
            }
        }
    }

    return adjustedBar;
  });

  // Return to chronological order (Oldest -> Newest)
  return adjusted.sort((a, b) => a.t - b.t);
}

/**
 * Applies a SINGLE newly-arrived split to ALREADY-ADJUSTED stored bars.
 *
 * Unlike adjustHistoryForBackfill — which treats every sc marker in the array
 * as a pending event — this assumes stored values already reflect all earlier
 * splits (the W/M merge-writer contract). It divides bars strictly older than
 * splitDate by 1/factor exactly once, stamps sc on the split-containing bar
 * for provenance, and fixes that bar's hybrid O/H/L.
 *
 * Reason: feeding stored bars back through the backwards pass re-applies
 * every retained marker — each merge would decay pre-split history further.
 *
 * @param bars Stored, already-adjusted bars (must have 'd' date strings)
 * @param splitDate The split ex-date (YYYY-MM-DD)
 * @param factor The raw split coefficient (e.g., 2.0 for a 2-for-1 split)
 * @returns A new array; bars without a usable 'd' are left untouched.
 */
export function applyNewSplitToStoredBars(
  bars: CompactBar[],
  splitDate: string,
  factor: number,
): CompactBar[] {
  if (!factor || factor === 1) return bars;
  const adjusted = applyIncrementalSplit(bars, splitDate, factor);
  const idx = adjusted.findIndex(b => barDateOf(b) >= splitDate);
  if (idx < 0) return adjusted;
  const stamped = { ...adjusted[idx], sc: factor };
  fixHybridSplitBar(stamped, factor);
  adjusted[idx] = stamped;
  return adjusted;
}

/**
 * Applies every splitHistory entry the stored bars have not yet absorbed —
 * exactly once each — and returns the full applied-splits set (previously
 * stored ∪ newly applied) for the caller to persist as `appliedSplits`.
 *
 * Marker semantics: stored bars permanently retain sc markers. A marker
 * (sc != null && sc !== 1) on a split's containing bar means the split is
 * already reflected in the stored values — the split is recorded as applied
 * without touching bars. This is the migration path for docs written before
 * `appliedSplits` existed.
 *
 * Out-of-range handling: splits after the last bar are skipped (not yet
 * arrived); splits before the first bar are recorded applied (the doc is
 * entirely post-split).
 *
 * @param bars Stored, already-adjusted bars — mutated in place
 * @param rawHistory symbol-data/{symbol}.splitHistory entries
 * @param storedApplied The doc's existing `appliedSplits` value (any shape)
 * @param logCtx Logging context: fn tag + symbol/endpoint for log payloads
 * @returns Sorted applied-split dates — always defined so callers may write
 *          the field unconditionally
 */
export function applyPendingSplitsToStoredBars(
  bars: CompactBar[],
  rawHistory: Array<{ date: string; factor: number }>,
  storedApplied: unknown,
  logCtx: { logPrefix: string; symbol: string; endpoint: string },
): string[] {
  const applied = new Set<string>(Array.isArray(storedApplied) ? storedApplied : []);
  const firstBarDate = bars[0] != null ? barDateOf(bars[0]) : '';
  const lastBarDate = bars.length ? barDateOf(bars[bars.length - 1]) : '';

  if (bars.length && firstBarDate && lastBarDate && Array.isArray(rawHistory) && rawHistory.length > 0) {
    const history = rawHistory
      .filter(e => typeof e?.date === 'string' && typeof e?.factor === 'number')
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date)); // oldest -> newest

    for (const entry of history) {
      const splitDate = entry.date;
      const factor = entry.factor;
      if (!splitDate || !factor || factor === 1 || factor < 0 || applied.has(splitDate)) continue;
      if (splitDate > lastBarDate) break; // history sorted oldest->newest: rest are future too
      if (splitDate < firstBarDate) {
        // Every bar in this doc is post-split — nothing to adjust; the split
        // is still accounted for so it is never reconsidered.
        applied.add(splitDate);
        continue;
      }

      const idx = bars.findIndex(b => barDateOf(b) >= splitDate);
      if (idx < 0) continue; // defensive: range check guarantees a containing bar
      if (bars[idx].sc != null && bars[idx].sc !== 1) {
        // Marker already present — split already reflected in stored values.
        applied.add(splitDate);
        continue;
      }

      const adjusted = applyNewSplitToStoredBars(bars, splitDate, factor);
      bars.length = 0;
      bars.push(...adjusted);
      applied.add(splitDate);
      console.log(`aFH ${logCtx.logPrefix} applying_new_split`, {
        symbol: logCtx.symbol, endpoint: logCtx.endpoint, splitDate, factor,
        barDate: bars[idx].d,
      });
    }
  }
  return [...applied].sort();
}

/**
 * Derives a bar's YYYY-MM-DD date — preferring the stored `d` string and
 * falling back to `t` (same discipline the W/M writers use for tip dates).
 * Returns '' when neither is usable.
 */
export function barDateOf(bar: CompactBar): string {
  if (typeof bar.d === 'string' && bar.d.length >= 10) return bar.d.slice(0, 10);
  if (typeof bar.t === 'number' && Number.isFinite(bar.t)) return new Date(bar.t).toISOString().slice(0, 10);
  return '';
}

/**
 * HEURISTIC: Check for "Hybrid" bars (Weekly/Monthly) where O/H/L are Pre-Split
 * but Close is Post-Split. This happens when a split occurs mid-period. The
 * bar's High is unadjusted (high), causing a chart spike. If O/H/L look
 * consistent with Pre-Split levels (relative to Close * SC), fix them in-place.
 * Mutates the passed bar object.
 */
export function fixHybridSplitBar(adjustedBar: CompactBar, sc: number): void {
  if (sc <= 1) return; // Forward splits only for now (most common source of spikes)
  const expectedPreSplit = (adjustedBar.c || 0) * sc;

  // Dynamic Threshold:
  // For large splits (e.g. 5:1, 20:1), a low threshold (0.5) is fine because PostSplit is small (0.2, 0.05).
  // For small splits (e.g. 2:1), PostSplit is 0.5. A 0.5 threshold is dangerous as it matches PostSplit exactly.
  // We need a threshold that is comfortably above PostSplit levels.
  // PostSplit Level = expectedPreSplit / sc.
  // We want Threshold > PostSplit Level * Buffer (e.g. 1.2x).
  // Threshold = ExpectedPreSplit * ThresholdFactor.
  // ExpectedPreSplit * ThresholdFactor > (ExpectedPreSplit / sc) * 1.2
  // ThresholdFactor > 1.2 / sc.
  // Also keep a floor of 0.5 for large splits.
  const minSafeFactor = 1.3 / sc;
  const thresholdFactor = Math.max(0.5, minSafeFactor);
  const threshold = expectedPreSplit * thresholdFactor;

  const fixMult = 1 / sc;

  // Adjust O/H/L if they look like Pre-Split values
  if (adjustedBar.o !== undefined && adjustedBar.o > threshold) {
     // console.log(`Fixing Hybrid Open: ${adjustedBar.d} ${adjustedBar.o} -> ${adjustedBar.o * fixMult} (Thresh: ${threshold})`);
     adjustedBar.o = Number((adjustedBar.o * fixMult).toFixed(4));
  }
  if (adjustedBar.h !== undefined && adjustedBar.h > threshold) {
     // console.log(`Fixing Hybrid High: ${adjustedBar.d} ${adjustedBar.h} -> ${adjustedBar.h * fixMult}`);
     adjustedBar.h = Number((adjustedBar.h * fixMult).toFixed(4));
  }
  if (adjustedBar.l !== undefined && adjustedBar.l > threshold) {
     // console.log(`Fixing Hybrid Low: ${adjustedBar.d} ${adjustedBar.l} -> ${adjustedBar.l * fixMult}`);
     adjustedBar.l = Number((adjustedBar.l * fixMult).toFixed(4));
  }
}

/**
 * Helper to apply a multiplier to OHLC fields.
 * Volume is NEVER adjusted.
 * Precision is clamped to 4 decimal places to avoid floating point drift.
 */
function adjustBarValues(bar: CompactBar, multiplier: number): CompactBar {
  // If multiplier is 1, return as is (optimization)
  if (multiplier === 1) return bar;

  return {
    ...bar,
    o: bar.o !== undefined ? Number((bar.o * multiplier).toFixed(4)) : undefined,
    h: bar.h !== undefined ? Number((bar.h * multiplier).toFixed(4)) : undefined,
    l: bar.l !== undefined ? Number((bar.l * multiplier).toFixed(4)) : undefined,
    c: bar.c !== undefined ? Number((bar.c * multiplier).toFixed(4)) : undefined,
    // Re-calculate changes if they exist
    ch: bar.ch !== undefined ? Number((bar.ch * multiplier).toFixed(4)) : undefined,
    // cp (Percent Change) remains constant during a split.
    
    // ac (Adjusted Close) is already adjusted by the provider (includes splits + dividends).
    // Do NOT apply the split multiplier again, or it will be double-adjusted.
    ac: bar.ac,
  };
}
