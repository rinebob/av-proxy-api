import {
  riskFreeRate,
  dividendYields,
  defaultDividendYield,
  roundingDecimals,
  markDivergenceWarnRatio,
  underlyingRetryAttempts,
  resolveDividendYield,
} from '../../../src/v2/historical-options-corpus/services/ohlc-interpolation.config';
import type { TimeSeriesApiObservation } from '../../../src/v2/historical-options-corpus/services/time-series-contract.utils';
import { toApiObservation } from '../../../src/v2/historical-options-corpus/services/time-series-contract.utils';

describe('ohlc-interpolation.config', () => {
  it('exports the pinned interpolation constants', () => {
    expect(riskFreeRate).toBe(0.04);
    expect(defaultDividendYield).toBe(0);
    expect(roundingDecimals).toBe(2);
    expect(markDivergenceWarnRatio).toBe(0.1);
    expect(underlyingRetryAttempts).toBe(1);
  });

  it('maps QQQ and TQQQ dividend yields', () => {
    expect(dividendYields.QQQ).toBe(0.005);
    expect(dividendYields.TQQQ).toBe(0);
  });

  it('resolveDividendYield returns the mapped yield for a known symbol', () => {
    expect(resolveDividendYield('QQQ')).toEqual({ dividendYield: 0.005, mapped: true });
    expect(resolveDividendYield('TQQQ')).toEqual({ dividendYield: 0, mapped: true });
  });

  it('resolveDividendYield falls back to default for an unmapped symbol', () => {
    expect(resolveDividendYield('AAPL')).toEqual({ dividendYield: 0, mapped: false });
  });
});

describe('TimeSeriesApiObservation interpolated fields', () => {
  it('accepts optional open/high/low strings (post-mapping attach)', () => {
    const obs: TimeSeriesApiObservation = { date: '2024-01-03', mark: '6.10' };
    obs.open = '2.54';
    obs.high = '6.01';
    obs.low = '2.03';
    expect(obs.open).toBe('2.54');
    expect(obs.high).toBe('6.01');
    expect(obs.low).toBe('2.03');
  });

  it('toApiObservation does not fabricate interpolated fields', () => {
    const record = { d: '2024-01-03', m: '6.10', iv: '0.20' };
    const obs = toApiObservation(record as never);
    expect(obs.mark).toBe('6.10');
    expect(obs.open).toBeUndefined();
    expect(obs.high).toBeUndefined();
    expect(obs.low).toBeUndefined();
  });
});
