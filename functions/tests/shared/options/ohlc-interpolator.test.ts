import {
  interpolateOhlc,
  interpolatorMarkCheck,
  buildAsTradedSeries,
  blackScholesMerton,
} from '@shared/options';
import type { InterpolationParams, OhlcObservation } from '@shared/options';

const SERIES = buildAsTradedSeries([
  { date: '2024-01-02', open: 99, high: 101, low: 98, close: 100 },
  { date: '2024-01-03', open: 100, high: 105, low: 99, close: 104 },
]);

const CALL: InterpolationParams = {
  strike: 100,
  expiration: '2024-02-03',
  optionType: 'call',
  riskFreeRate: 0.05,
  dividendYield: 0,
  roundingDecimals: 2,
};

const obs = (over: Partial<OhlcObservation> = {}): OhlcObservation => ({
  date: '2024-01-03',
  impliedVolatility: 0.2,
  mark: 6.1,
  ...over,
});

describe('interpolateOhlc', () => {
  it('returns {open, high, low} strings at roundingDecimals for a call', () => {
    const out = interpolateOhlc(obs(), SERIES, CALL);
    expect(out).not.toBeNull();
    expect(out!.open).toMatch(/^\d+\.\d{2}$/);
    expect(out!.high).toMatch(/^\d+\.\d{2}$/);
    expect(out!.low).toMatch(/^\d+\.\d{2}$/);
    const o = Number(out!.open), h = Number(out!.high), l = Number(out!.low);
    // call is monotone in S: S_l=99 <= S_o=100 <= S_h=105
    expect(h).toBeGreaterThanOrEqual(o);
    expect(h).toBeGreaterThanOrEqual(l);
    expect(l).toBeLessThanOrEqual(o);
  });

  it('matches BSM at each underlying price point', () => {
    const T = 31 / 365; // 2024-01-03 → 2024-02-03
    const base = {
      strike: 100, timeToExpiryYears: T, riskFreeRate: 0.05,
      dividendYield: 0, impliedVolatility: 0.2, optionType: 'call' as const,
    };
    const out = interpolateOhlc(obs(), SERIES, CALL)!;
    expect(out.open).toBe(
      blackScholesMerton({ ...base, underlyingPrice: 100 }).toFixed(2));
    expect(out.high).toBe(
      blackScholesMerton({ ...base, underlyingPrice: 105 }).toFixed(2));
    expect(out.low).toBe(
      blackScholesMerton({ ...base, underlyingPrice: 99 }).toFixed(2));
  });

  it('produces a valid candle for a put (high ≥ low)', () => {
    const out = interpolateOhlc(obs(), SERIES, { ...CALL, optionType: 'put' })!;
    // put is anti-monotone in S: option-high at S_low=99, option-low at S_high=105
    expect(Number(out.high)).toBeGreaterThanOrEqual(Number(out.low));
    const T = 31 / 365;
    const base = {
      strike: 100, timeToExpiryYears: T, riskFreeRate: 0.05,
      dividendYield: 0, impliedVolatility: 0.2, optionType: 'put' as const,
    };
    expect(out.high).toBe(
      blackScholesMerton({ ...base, underlyingPrice: 99 }).toFixed(2));
    expect(out.low).toBe(
      blackScholesMerton({ ...base, underlyingPrice: 105 }).toFixed(2));
  });

  it('honors a non-default roundingDecimals', () => {
    const out = interpolateOhlc(obs(), SERIES, { ...CALL, roundingDecimals: 4 })!;
    expect(out.open).toMatch(/^\d+\.\d{4}$/);
  });

  it.each([undefined, null, 0, -0.3, NaN])(
    'returns null when impliedVolatility is %p — no fabricated flat candle',
    (iv) => {
      expect(
        interpolateOhlc(obs({ impliedVolatility: iv as number }), SERIES, CALL),
      ).toBeNull();
    },
  );

  it('returns null when the date has no underlying bar', () => {
    expect(interpolateOhlc(obs({ date: '2024-01-09' }), SERIES, CALL)).toBeNull();
  });

  it('returns null on an empty series (never throws)', () => {
    expect(interpolateOhlc(obs(), new Map(), CALL)).toBeNull();
  });

  it('returns null when the expiration is malformed', () => {
    expect(
      interpolateOhlc(obs(), SERIES, { ...CALL, expiration: 'not-a-date' }),
    ).toBeNull();
  });

  it('returns intrinsic values on expiration day (T=0)', () => {
    const out = interpolateOhlc(
      obs(), SERIES, { ...CALL, expiration: '2024-01-03' },
    )!;
    expect(Number(out.open)).toBeCloseTo(Math.max(100 - 100, 0), 6);
    expect(Number(out.high)).toBeCloseTo(Math.max(105 - 100, 0), 6);
    expect(Number(out.low)).toBeCloseTo(Math.max(99 - 100, 0), 6);
  });

  it('returns intrinsic values when expiration precedes the observation (negative T)', () => {
    const out = interpolateOhlc(
      obs(), SERIES, { ...CALL, expiration: '2024-01-01', optionType: 'put' },
    )!;
    expect(Number(out.high)).toBeCloseTo(Math.max(100 - 99, 0), 6);
    expect(Number(out.low)).toBeCloseTo(Math.max(100 - 105, 0), 6);
  });
});

describe('interpolatorMarkCheck', () => {
  it('returns the model price at S_close for divergence comparison', () => {
    const model = interpolatorMarkCheck(SERIES, CALL, '2024-01-03', 0.2);
    const T = 31 / 365;
    const expected = blackScholesMerton({
      underlyingPrice: 104, strike: 100, timeToExpiryYears: T,
      riskFreeRate: 0.05, dividendYield: 0, impliedVolatility: 0.2,
      optionType: 'call',
    });
    expect(model).toBeCloseTo(expected, 6);
    expect(typeof model).toBe('number');
  });

  it('returns null when the date has no underlying bar', () => {
    expect(interpolatorMarkCheck(SERIES, CALL, '2024-01-09', 0.2)).toBeNull();
  });

  it('returns null when impliedVolatility is degenerate', () => {
    expect(interpolatorMarkCheck(SERIES, CALL, '2024-01-03', 0)).toBeNull();
  });
});
