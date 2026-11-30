/**
 * Tests for shared/options black-scholes.utils (Task #281).
 *
 * Verifies the Black-Scholes-Merton pricing util used by read-time
 * interpolated OHLC: textbook call/put values, dividend-yield direction,
 * intrinsic fallback at T<=0, non-negative clamp, and normalCdf accuracy.
 */
import {
  blackScholesMerton,
  normalCdf,
} from '@shared/options/black-scholes.utils';

describe('normalCdf', () => {
  it('returns 0.5 at x=0 and approaches bounds for large |x|', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(3)).toBeCloseTo(0.99865, 3);
    expect(normalCdf(-3)).toBeCloseTo(0.00135, 3);
    expect(normalCdf(10)).toBe(1);
    expect(normalCdf(-10)).toBeLessThan(1e-15);
  });

  it('is symmetric: N(x) = 1 - N(-x)', () => {
    expect(normalCdf(1.96)).toBeCloseTo(1 - normalCdf(-1.96), 10);
  });
});

describe('blackScholesMerton', () => {
  const ATM = {
    underlyingPrice: 100,
    strike: 100,
    timeToExpiryYears: 1,
    riskFreeRate: 0.05,
    dividendYield: 0,
    impliedVolatility: 0.2,
  };

  it('prices the textbook ATM call and put (q=0)', () => {
    expect(blackScholesMerton({ ...ATM, optionType: 'call' })).toBeCloseTo(10.45, 2);
    expect(blackScholesMerton({ ...ATM, optionType: 'put' })).toBeCloseTo(5.57, 2);
  });

  it('satisfies put-call parity', () => {
    const call = blackScholesMerton({ ...ATM, optionType: 'call' });
    const put = blackScholesMerton({ ...ATM, optionType: 'put' });
    const parity = ATM.underlyingPrice - ATM.strike * Math.exp(-ATM.riskFreeRate * ATM.timeToExpiryYears);
    expect(call - put).toBeCloseTo(parity, 6);
  });

  it('prices lower calls when dividend yield increases', () => {
    const noDiv = blackScholesMerton({ ...ATM, optionType: 'call' });
    const withDiv = blackScholesMerton({ ...ATM, dividendYield: 0.03, optionType: 'call' });
    expect(withDiv).toBeLessThan(noDiv);
    expect(withDiv).toBeCloseTo(8.65, 1);
  });

  it('returns intrinsic value when T <= 0', () => {
    const expiredCall = blackScholesMerton({ ...ATM, underlyingPrice: 110, timeToExpiryYears: 0, optionType: 'call' });
    const expiredPut = blackScholesMerton({ ...ATM, underlyingPrice: 110, timeToExpiryYears: 0, optionType: 'put' });
    expect(expiredCall).toBe(10);
    expect(expiredPut).toBe(0);

    const negativeT = blackScholesMerton({ ...ATM, underlyingPrice: 90, timeToExpiryYears: -0.01, optionType: 'put' });
    expect(negativeT).toBe(10);
  });

  it('never returns a negative or non-finite price for edge inputs', () => {
    const deepOtm = blackScholesMerton({
      ...ATM,
      underlyingPrice: 50,
      strike: 150,
      timeToExpiryYears: 0.1,
      impliedVolatility: 0.3,
      optionType: 'call',
    });
    expect(deepOtm).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(deepOtm)).toBe(true);

    const zeroUnderlying = blackScholesMerton({ ...ATM, underlyingPrice: 0, optionType: 'call' });
    expect(zeroUnderlying).toBe(0);

    const zeroUnderlyingPut = blackScholesMerton({ ...ATM, underlyingPrice: 0, optionType: 'put' });
    expect(zeroUnderlyingPut).toBeCloseTo(ATM.strike * Math.exp(-ATM.riskFreeRate * ATM.timeToExpiryYears), 4);
  });
});
