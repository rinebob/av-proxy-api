import type { SvtAvSymbolMatch } from '@shared/alpha-vantage';
import {
  SUPPORTED_SYMBOL_TYPES,
  strictMatchCandidates,
  preferUSRegion,
  resolveSymbolOnboarding,
} from '../../../src/v2/alpha-vantage/services/symbol-onboarding.service';

/** Minimal SvtAvSymbolMatch fixture — override per case. */
function match(overrides: Partial<SvtAvSymbolMatch> = {}): SvtAvSymbolMatch {
  return {
    symbol: 'NVDA',
    name: 'NVIDIA Corp',
    type: 'Equity',
    region: 'United States',
    marketOpen: '09:30',
    marketClose: '16:00',
    timezone: 'UTC-04',
    currency: 'USD',
    matchScore: '1.0000',
    ...overrides,
  };
}

describe('SUPPORTED_SYMBOL_TYPES', () => {
  it('is exactly Equity + ETF', () => {
    expect([...SUPPORTED_SYMBOL_TYPES]).toEqual(['Equity', 'ETF']);
  });
});

describe('strictMatchCandidates', () => {
  it('keeps only exact-symbol candidates with matchScore 1.0', () => {
    const candidates = [
      match(),
      match({ symbol: 'NVDA', matchScore: '0.9234' }),
      match({ symbol: 'NVDAX' }),
      match({ symbol: 'NV' }),
    ];
    const out = strictMatchCandidates('NVDA', candidates);
    expect(out).toHaveLength(1);
    expect(out[0].matchScore).toBe('1.0000');
  });

  it('coerces string matchScore ("1.0000" → 1.0)', () => {
    const out = strictMatchCandidates('NVDA', [match({ matchScore: '1.0000' })]);
    expect(out).toHaveLength(1);
  });

  it('is case-insensitive on both sides', () => {
    expect(strictMatchCandidates('NVDA', [match({ symbol: 'nvda' })])).toHaveLength(1);
    expect(strictMatchCandidates('nvda', [match()])).toHaveLength(1);
  });

  it('treats missing symbol/score as non-matches', () => {
    const partial = { ...match(), symbol: undefined, matchScore: undefined } as unknown as SvtAvSymbolMatch;
    expect(strictMatchCandidates('NVDA', [partial])).toHaveLength(0);
  });

  it('coerces a numeric matchScore', () => {
    const numeric = { ...match(), matchScore: 1 } as unknown as SvtAvSymbolMatch;
    expect(strictMatchCandidates('NVDA', [numeric])).toHaveLength(1);
  });

  it('returns empty for an empty candidate list', () => {
    expect(strictMatchCandidates('NVDA', [])).toHaveLength(0);
  });
});

describe('preferUSRegion', () => {
  it('filters to United States matches', () => {
    const us = match();
    const uk = match({ region: 'United Kingdom' });
    const out = preferUSRegion([us, uk]);
    expect(out).toEqual([us]);
  });

  it('returns the input unmodified when filtering would empty the set', () => {
    const uk1 = match({ region: 'United Kingdom' });
    const uk2 = match({ region: 'Germany' });
    const input = [uk1, uk2];
    expect(preferUSRegion(input)).toBe(input);
  });

  it('passes a single match through unchanged', () => {
    const single = [match({ region: 'United Kingdom' })];
    expect(preferUSRegion(single)).toBe(single);
  });
});

describe('resolveSymbolOnboarding', () => {
  const search = (results: SvtAvSymbolMatch[]) =>
    jest.fn().mockResolvedValue(results);

  it('returns SYMBOL_NOT_FOUND when no strict match exists', async () => {
    const out = await resolveSymbolOnboarding('ZZZ', {
      search: search([match({ symbol: 'ZZZA' })]),
    });
    expect(out).toEqual({ ok: false, reason: 'SYMBOL_NOT_FOUND' });
  });

  it('accepts a single strict match and maps avFields', async () => {
    const out = await resolveSymbolOnboarding('NVDA', { search: search([match()]) });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.avFields).toEqual({
        symbol: 'NVDA',
        name: 'NVIDIA Corp',
        type: 'Equity',
        region: 'United States',
        marketOpen: '09:30',
        marketClose: '16:00',
        timezone: 'UTC-04',
        currency: 'USD',
        matchScore: '1.0000',
      });
    }
  });

  it('accepts ETF type', async () => {
    const out = await resolveSymbolOnboarding('QQQ', { search: search([match({ symbol: 'QQQ', type: 'ETF' })]) });
    expect(out.ok).toBe(true);
  });

  it('returns UNSUPPORTED_TYPE with observed type in detail', async () => {
    const out = await resolveSymbolOnboarding('EUR', {
      search: search([match({ symbol: 'EUR', type: 'Mutual Fund' })]),
    });
    expect(out).toEqual({ ok: false, reason: 'UNSUPPORTED_TYPE', detail: 'Mutual Fund' });
  });

  it('returns AMBIGUOUS_MATCH with surviving count in detail when multiple strict matches survive US tiebreak', async () => {
    const out = await resolveSymbolOnboarding('AVD', {
      search: search([match({ symbol: 'AVD' }), match({ symbol: 'AVD', name: 'Alt' })]),
    });
    expect(out).toEqual({ ok: false, reason: 'AMBIGUOUS_MATCH', detail: '2' });
  });

  it('returns AMBIGUOUS_MATCH for an all-non-US multi-match (preferUSRegion passthrough)', async () => {
    const out = await resolveSymbolOnboarding('AVD', {
      search: search([
        match({ symbol: 'AVD', region: 'United Kingdom' }),
        match({ symbol: 'AVD', region: 'Germany' }),
      ]),
    });
    expect(out).toEqual({ ok: false, reason: 'AMBIGUOUS_MATCH', detail: '2' });
  });

  it('prefers the US match on multi-match', async () => {
    const us = match({ symbol: 'AVD' });
    const uk = match({ symbol: 'AVD', region: 'United Kingdom' });
    const out = await resolveSymbolOnboarding('AVD', { search: search([uk, us]) });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.avFields.region).toBe('United States');
    }
  });
});
