/**
 * OHLC interpolator for interpolated option bars (Topic #3, Task #283).
 *
 * Orchestrates one observation + the as-traded underlying series →
 * `{open, high, low}` price strings for an option's daily bar. `null`
 * means "not interpolable" — the response omits the fields rather than
 * fabricating a flat candle.
 *
 * The option-high/low are the max/min of the model price over the
 * underlying's range, not a positional map of `BSM(S_high)`/`BSM(S_low)`:
 * a put is anti-monotone in S, so its option-high sits at the
 * underlying's LOW. max/min reduces to the positional map for calls and
 * keeps `high ≥ low` true for both option types.
 */

import { blackScholesMerton } from './black-scholes.utils';
import type { AsTradedBar } from './as-traded-price.utils';
import { calendarDaysBetween } from './contract-length.utils';

/** Interpolated option OHLC — string prices matching the response's existing fields. */
export interface InterpolatedOhlc {
  open: string;
  high: string;
  low: string;
}

/** One stored observation, numbers already parsed from storage strings. */
export interface OhlcObservation {
  /** ISO date (YYYY-MM-DD). */
  date: string;
  /** Implied volatility (e.g. 0.2 for 20%). Missing/<=0 → not interpolable. */
  impliedVolatility?: number | null;
  /** The option's actual close — carried for the mark-check comparison. */
  mark: number;
}

/** Contract + market constants for the interpolation. */
export interface InterpolationParams {
  /** Strike price (as-traded terms — same scale as `AsTradedBar`). */
  strike: number;
  /** ISO expiration date (YYYY-MM-DD). */
  expiration: string;
  /** Option type. */
  optionType: 'call' | 'put';
  /** Risk-free interest rate (e.g. 0.04). */
  riskFreeRate: number;
  /** Continuous dividend yield — arrives resolved; config/warn lives BE-side. */
  dividendYield: number;
  /** Decimal places for the price strings (e.g. 2). */
  roundingDecimals: number;
}

/** Years to expiry from an observation date; null when either date is invalid. */
function timeToExpiryYears(date: string, expiration: string): number | null {
  const days = calendarDaysBetween(date, expiration);
  // calendarDaysBetween is inclusive (same day → 1); DTE is exclusive —
  // expiration-day observations get T=0 → the intrinsic path.
  return days === null ? null : (days - 1) / 365;
}

function formatPrice(n: number, decimals: number): string {
  const d = Number.isInteger(decimals) && decimals >= 0 && decimals <= 20 ? decimals : 2;
  return n.toFixed(d);
}

/**
 * Interpolates one observation's option OHLC. Returns null when the
 * observation is not interpolable: iv missing/<=0, no underlying bar for
 * `date`, or an unparseable expiration.
 */
export function interpolateOhlc(
  observation: OhlcObservation,
  asTradedSeries: Map<string, AsTradedBar>,
  params: InterpolationParams,
): InterpolatedOhlc | null {
  const iv = observation.impliedVolatility;
  if (iv === undefined || iv === null || !(iv > 0)) return null;

  const bar = asTradedSeries.get(observation.date);
  if (!bar) return null;

  const T = timeToExpiryYears(observation.date, params.expiration);
  if (T === null) return null;

  const base = {
    strike: params.strike,
    timeToExpiryYears: T,
    riskFreeRate: params.riskFreeRate,
    dividendYield: params.dividendYield,
    impliedVolatility: iv,
    optionType: params.optionType,
  };

  const o = blackScholesMerton({ ...base, underlyingPrice: bar.o });
  const h = blackScholesMerton({ ...base, underlyingPrice: bar.h });
  const l = blackScholesMerton({ ...base, underlyingPrice: bar.l });
  const d = params.roundingDecimals;

  return {
    open: formatPrice(o, d),
    high: formatPrice(Math.max(h, l), d),
    low: formatPrice(Math.min(h, l), d),
  };
}

/**
 * Model price at the underlying's close for the divergence warn-log —
 * `BSM(S_close, …)`. Returns null when not interpolable (no bar, iv<=0).
 * The BE compares the result to the observation's actual `mark`.
 */
export function interpolatorMarkCheck(
  asTradedSeries: Map<string, AsTradedBar>,
  params: InterpolationParams,
  date: string,
  impliedVolatility: number,
): number | null {
  if (!(impliedVolatility > 0)) return null;
  const bar = asTradedSeries.get(date);
  if (!bar) return null;
  const T = timeToExpiryYears(date, params.expiration);
  if (T === null) return null;
  return blackScholesMerton({
    underlyingPrice: bar.c,
    strike: params.strike,
    timeToExpiryYears: T,
    riskFreeRate: params.riskFreeRate,
    dividendYield: params.dividendYield,
    impliedVolatility,
    optionType: params.optionType,
  });
}
