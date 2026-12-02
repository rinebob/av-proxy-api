/**
 * Verification — Task #296: Symbol-onboarding service + bulkImport strict-match swap.
 * READ-ONLY — exercises the real symbol-onboarding.service module (the same code
 * path bulkImportSymbolsV2 and the onSymbolAdded trigger call) and performs a
 * source-wiring check on bulk-import-symbols.function.ts. No prod writes, no
 * AV calls (search dep is stubbed — the seam under test is resolution logic).
 *
 * Usage:
 *   cd functions
 *   npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/partner-296-symbol-onboarding.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import type { SvtAvSymbolMatch } from '@shared/alpha-vantage';
import {
  SUPPORTED_SYMBOL_TYPES,
  strictMatchCandidates,
  preferUSRegion,
  resolveSymbolOnboarding,
} from '../../src/v2/alpha-vantage/services/symbol-onboarding.service';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exit(1);
  }
  console.log(`PASS: ${message}`);
}

function match(overrides: Partial<SvtAvSymbolMatch> = {}): SvtAvSymbolMatch {
  return {
    symbol: 'NVDA', name: 'NVIDIA Corp', type: 'Equity', region: 'United States',
    marketOpen: '09:30', marketClose: '16:00', timezone: 'UTC-04', currency: 'USD',
    matchScore: '1.0000', ...overrides,
  };
}

async function main(): Promise<void> {
  console.log('--- Verifying symbol-onboarding service (Task #296) ---\n');

  // 1. Allowlist constant ----------------------------------------------------
  assert(
    JSON.stringify([...SUPPORTED_SYMBOL_TYPES]) === '["Equity","ETF"]',
    `SUPPORTED_SYMBOL_TYPES = ${JSON.stringify(SUPPORTED_SYMBOL_TYPES)}`,
  );

  // 2. strictMatchCandidates — bulkImport's exact rule -----------------------
  const mixed = [
    match(),
    match({ matchScore: '0.9234' }),
    match({ symbol: 'NVDAX' }),
    match({ symbol: 'NV' }),
  ];
  const strict = strictMatchCandidates('NVDA', mixed);
  assert(strict.length === 1 && strict[0].matchScore === '1.0000',
    'strictMatchCandidates keeps only exact-symbol score-1.0 candidates');
  assert(strictMatchCandidates('NVDA', [match({ symbol: 'nvda' })]).length === 1,
    'strictMatchCandidates is case-insensitive on the candidate side');
  assert(strictMatchCandidates('nvda', [match()]).length === 1,
    'strictMatchCandidates is case-insensitive on the request side');
  assert(strictMatchCandidates('NVDA', [{ ...match(), symbol: undefined, matchScore: undefined } as never]).length === 0,
    'strictMatchCandidates rejects missing symbol/score');

  // 3. preferUSRegion --------------------------------------------------------
  const us = match();
  const uk = match({ region: 'United Kingdom' });
  assert(preferUSRegion([us, uk]).length === 1, 'preferUSRegion filters to United States');
  const nonUs = [uk, match({ region: 'Germany' })];
  assert(preferUSRegion(nonUs) === nonUs,
    'preferUSRegion returns input unmodified when the filter would empty the set');

  // 4. resolveSymbolOnboarding — full outcome matrix -------------------------
  const search = (r: SvtAvSymbolMatch[]) => async () => r;

  const notFound = await resolveSymbolOnboarding('ZZZ', { search: search([match({ symbol: 'ZZZA' })]) });
  assert(!notFound.ok && notFound.reason === 'SYMBOL_NOT_FOUND',
    'resolve: zero strict matches → SYMBOL_NOT_FOUND');

  const ok = await resolveSymbolOnboarding('NVDA', { search: search([match()]) });
  assert(ok.ok && ok.avFields.symbol === 'NVDA' && ok.avFields.type === 'Equity'
      && ok.avFields.region === 'United States' && ok.avFields.currency === 'USD',
    'resolve: single strict match → avFields mapped to doc shape');

  const etf = await resolveSymbolOnboarding('QQQ', { search: search([match({ symbol: 'QQQ', type: 'ETF' })]) });
  assert(etf.ok, 'resolve: ETF type accepted by allowlist');

  const unsupported = await resolveSymbolOnboarding('EUR', { search: search([match({ symbol: 'EUR', type: 'Mutual Fund' })]) });
  assert(!unsupported.ok && unsupported.reason === 'UNSUPPORTED_TYPE' && unsupported.detail === 'Mutual Fund',
    'resolve: non-allowlist type → UNSUPPORTED_TYPE + observed type in detail');

  const ambiguous = await resolveSymbolOnboarding('AVD', {
    search: search([match({ symbol: 'AVD' }), match({ symbol: 'AVD', name: 'Alt' })]),
  });
  assert(!ambiguous.ok && ambiguous.reason === 'AMBIGUOUS_MATCH',
    'resolve: multi strict match surviving US tiebreak → AMBIGUOUS_MATCH');

  const usTie = await resolveSymbolOnboarding('AVD', {
    search: search([match({ symbol: 'AVD', region: 'United Kingdom' }), match({ symbol: 'AVD' })]),
  });
  assert(usTie.ok && usTie.avFields.region === 'United States',
    'resolve: US tiebreak prefers the United States match');

  // 5. bulkImport wiring — calls the shared filter, inline copy gone ---------
  const src = readFileSync(join(__dirname, '../../src/v2/alpha-vantage/bulk-import/bulk-import-symbols.function.ts'), 'utf-8');
  assert(src.includes("import { strictMatchCandidates } from '../services/symbol-onboarding.service'"),
    'bulkImport imports strictMatchCandidates from the service');
  assert(/strictMatchCandidates\(symbol,\s*candidates/.test(src),
    'bulkImport calls strictMatchCandidates(symbol, candidates)');
  assert(!src.includes('matchScore === 1.0'),
    'bulkImport inline strict-match filter removed (no leftover matchScore === 1.0)');
  assert(!src.includes('preferUSRegion'),
    'bulkImport does NOT apply the US tiebreak (queue-for-review semantics preserved)');

  console.log('\n=== All verification checks passed ===');
}

main().catch((err) => {
  console.error('Verification failed with error:', err);
  process.exit(1);
});
