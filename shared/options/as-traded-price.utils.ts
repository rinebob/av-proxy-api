/**
 * As-traded underlying price reconstruction for interpolated option OHLC
 * (Topic #3, Task #282).
 *
 * `sa-time-series` bars are split-adjusted: pre-split bars are divided by
 * the product of all later split coefficients (`sc`). Option strikes and
 * marks are denominated in as-traded terms, so the underlying must be
 * reconstructed to that same scale: `asTraded = adjusted × cumulative sc`
 * for all splits strictly after the bar's date.
 *
 * Convention pinned against prod TQQQ data: `sc=2` on 2022-01-13 (2:1
 * split) with pre-split adjusted close 38.17 (2022-01-12) → as-traded
 * 76.34. Multiply is correct — divide would invert the adjustment.
 */

/** Structural input — field names match `DailyAdjustedBar` so either type feeds it. */
export interface UnderlyingBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  splitCoefficient?: number;
}

/** Bar in as-traded terms (same scale as the contract's strike/marks). */
export interface AsTradedBar {
  o: number;
  h: number;
  l: number;
  c: number;
}

/**
 * Returns a date-keyed map of bars in as-traded terms. A bar's `sc` marks
 * the split on its own date and applies to *older* bars only — the split
 * bar itself already trades at post-split scale. Bars with `sc` absent or
 * `1` contribute nothing. Input order does not matter; bars are sorted
 * internally.
 */
export function buildAsTradedSeries(bars: UnderlyingBar[]): Map<string, AsTradedBar> {
  const sorted = [...bars].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const map = new Map<string, AsTradedBar>();

  let cumulative = 1;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const bar = sorted[i];
    map.set(bar.date, {
      o: bar.open * cumulative,
      h: bar.high * cumulative,
      l: bar.low * cumulative,
      c: bar.close * cumulative,
    });
    const sc = bar.splitCoefficient;
    // sc<=0/NaN is malformed data — treat as 1 rather than zeroing the series
    if (sc !== undefined && sc !== 1 && sc > 0 && Number.isFinite(sc)) cumulative *= sc;
  }
  return map;
}
