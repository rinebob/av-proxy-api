/**
 * Black-Scholes-Merton pricing for interpolated option OHLC (Topic #3).
 *
 * Computes a theoretical option price from underlying price, strike, time to
 * expiry (years), risk-free rate, dividend yield, implied volatility, and
 * option type. Handles edge cases: T<=0 falls back to intrinsic value, and
 * results are clamped to be non-negative.
 */

export interface BsmInputs {
  /** Underlying price (as-traded terms — same scale as the strike). */
  underlyingPrice: number;
  /** Strike price. */
  strike: number;
  /** Time to expiry in years (calendar days / 365). <=0 → intrinsic value. */
  timeToExpiryYears: number;
  /** Risk-free interest rate (e.g. 0.04). */
  riskFreeRate: number;
  /** Continuous dividend yield (e.g. 0.005 for 0.5%). */
  dividendYield: number;
  /** Implied volatility (e.g. 0.2 for 20%). */
  impliedVolatility: number;
  /** Option type. */
  optionType: 'call' | 'put';
}

/** Standard normal cumulative distribution function (Abramowitz & Stegun 26.2.17). */
export function normalCdf(x: number): number {
  if (x === Infinity) return 1;
  if (x === -Infinity) return 0;
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const poly =
    t *
    (0.319381530 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const phi = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
  const cdf = x >= 0 ? 1 - phi * poly : phi * poly;
  return Math.min(1, Math.max(0, cdf));
}

/**
 * Black-Scholes-Merton option price. Returns intrinsic value when
 * timeToExpiryYears <= 0 or when underlying/strike/vol inputs are degenerate.
 * Always returns a finite, non-negative number.
 */
export function blackScholesMerton(inputs: BsmInputs): number {
  const {
    underlyingPrice: S,
    strike: K,
    timeToExpiryYears: T,
    riskFreeRate: r,
    dividendYield: q,
    impliedVolatility: sigma,
    optionType,
  } = inputs;

  const intrinsic = optionType === 'call' ? Math.max(S - K, 0) : Math.max(K - S, 0);
  if (T <= 0 || sigma <= 0) return intrinsic;

  // Degenerate inputs: S<=0 makes a call worthless; a put is worth the
  // discounted strike (S=0 → K*e^{-rT}, matching the limiting BSM value).
  if (S <= 0) {
    return optionType === 'call' ? 0 : K * Math.exp(-r * T);
  }
  if (K <= 0) {
    return optionType === 'call' ? S * Math.exp(-q * T) : 0;
  }

  const volSqrtT = sigma * Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r - q + sigma * sigma / 2) * T) / volSqrtT;
  const d2 = d1 - volSqrtT;

  const discountS = Math.exp(-q * T);
  const discountK = Math.exp(-r * T);

  const price =
    optionType === 'call'
      ? S * discountS * normalCdf(d1) - K * discountK * normalCdf(d2)
      : K * discountK * normalCdf(-d2) - S * discountS * normalCdf(-d1);

  // Numerical noise can push deep-OTM results slightly below zero.
  return Math.max(0, price);
}
