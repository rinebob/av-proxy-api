import { TimeSeriesInterval, TRACKED_SYMBOL_V2_FIELDS } from '@shared/alpha-vantage';
import {
  AVAILABLE_INTERVALS,
  SYMBOL_ADDED_FAILURE_REASONS,
  validateSymbolAddedPayload,
  type SymbolAddedPayloadV1,
} from '../../../src/v2/partner/schemas/symbol-added.schema';

const readyPayload: SymbolAddedPayloadV1 = {
  version: 'v1',
  symbols: ['NVDA'],
  addedAtUTC: '2026-11-29T00:00:00.000Z',
  status: 'ready',
  availableIntervals: AVAILABLE_INTERVALS,
  companyInfoAvailable: true,
};

describe('TRACKED_SYMBOL_V2_FIELDS', () => {
  it('carries SOURCE = _source', () => {
    expect(TRACKED_SYMBOL_V2_FIELDS.SOURCE).toBe('_source');
  });
});

describe('validateSymbolAddedPayload — ready', () => {
  it('accepts a valid ready payload (regression)', () => {
    expect(validateSymbolAddedPayload(readyPayload)).toEqual(readyPayload);
  });

  it('accepts source when present', () => {
    const p = validateSymbolAddedPayload({ ...readyPayload, source: 'manual-add' });
    expect(p.source).toBe('manual-add');
  });

  it('rejects ready with empty availableIntervals', () => {
    expect(() =>
      validateSymbolAddedPayload({ ...readyPayload, availableIntervals: [] }),
    ).toThrow(/availableIntervals/);
  });

  it('rejects ready carrying failureReason', () => {
    expect(() =>
      validateSymbolAddedPayload({ ...readyPayload, failureReason: 'BACKFILL_FAILED' }),
    ).toThrow(/failureReason/);
  });
});

describe('validateSymbolAddedPayload — failed', () => {
  const failedPayload = {
    ...readyPayload,
    status: 'failed' as const,
    availableIntervals: [] as TimeSeriesInterval[],
    companyInfoAvailable: false,
    failureReason: 'SYMBOL_NOT_FOUND' as const,
  };

  it.each(SYMBOL_ADDED_FAILURE_REASONS)('accepts failed with reason %s and empty intervals', (reason) => {
    const p = validateSymbolAddedPayload({ ...failedPayload, failureReason: reason });
    expect(p.status).toBe('failed');
    expect(p.failureReason).toBe(reason);
  });

  it('rejects failed without failureReason', () => {
    const { failureReason: _drop, ...noReason } = failedPayload;
    expect(() => validateSymbolAddedPayload(noReason)).toThrow(/failureReason/);
  });

  it('rejects failed with an unknown failureReason', () => {
    expect(() =>
      validateSymbolAddedPayload({ ...failedPayload, failureReason: 'NOT_A_REASON' }),
    ).toThrow(/failureReason/);
  });

  it('rejects failed carrying populated intervals', () => {
    expect(() =>
      validateSymbolAddedPayload({ ...failedPayload, availableIntervals: AVAILABLE_INTERVALS }),
    ).toThrow(/availableIntervals/);
  });
});

describe('validateSymbolAddedPayload — contract guards', () => {
  it('rejects an unknown status', () => {
    expect(() =>
      validateSymbolAddedPayload({ ...readyPayload, status: 'weird' }),
    ).toThrow(/status/);
  });

  it('rejects a non-string source', () => {
    expect(() =>
      validateSymbolAddedPayload({ ...readyPayload, source: 42 }),
    ).toThrow(/source/);
  });

  it('rejects an empty-string source', () => {
    expect(() =>
      validateSymbolAddedPayload({ ...readyPayload, source: '' }),
    ).toThrow(/source/);
  });
});
