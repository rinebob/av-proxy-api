/**
 * Configuration for read-time interpolated option OHLC (Topic #3, Task #284).
 *
 * Constants feeding `interpolateOhlc` / `interpolatorMarkCheck` in
 * `shared/options` — consumed by `partnerHistoricalOptionsContractV2`'s
 * interpolation pass. Tunables are deliberately centralized here rather
 * than spread across the handler.
 */

/** Risk-free rate for BSM (e.g. 0.04 = 4%). */
export const riskFreeRate = 0.04;

/**
 * Continuous dividend yields by underlying symbol (e.g. 0.005 = 0.5%).
 * Symbols absent from the map fall back to `defaultDividendYield` and the
 * handler warn-logs once per request.
 */
export const dividendYields: Record<string, number> = {
  QQQ: 0.005,
  TQQQ: 0.0,
};

/** Dividend yield for symbols absent from `dividendYields`. */
export const defaultDividendYield = 0.0;

/** Decimal places for the interpolated price strings. */
export const roundingDecimals = 2;

/**
 * Warn-log threshold for `|BSM(S_close) − mark|` — a divergence beyond
 * this ratio flags the observation for review (model drift, stale IV, or
 * bad underlying data). Start conservative; tune from production signal.
 */
export const markDivergenceWarnRatio = 0.1;

/** Transient-error retries before the underlying read degrades. */
export const underlyingRetryAttempts = 1;

/**
 * Resolves the dividend yield for a symbol. `mapped: false` means the
 * default was applied — the caller decides whether to warn-log (once per
 * request, not per observation).
 */
export function resolveDividendYield(symbol: string): {
  dividendYield: number;
  mapped: boolean;
} {
  const mapped = Object.prototype.hasOwnProperty.call(dividendYields, symbol);
  return {
    dividendYield: mapped ? dividendYields[symbol] : defaultDividendYield,
    mapped,
  };
}
