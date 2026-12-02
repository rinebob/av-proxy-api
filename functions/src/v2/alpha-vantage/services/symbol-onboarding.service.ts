import type { AvSymbol, SvtAvSymbolMatch } from '@shared/alpha-vantage';
import type { SymbolAddedFailureReason } from '../../partner/schemas/symbol-added.schema';

/**
 * Symbol types allowed onto the tracked-symbols universe via partner
 * onboarding (Topic #274). Types outside this set reject as
 * `UNSUPPORTED_TYPE` — e.g. mutual funds, forex pairs.
 */
export const SUPPORTED_SYMBOL_TYPES = ['Equity', 'ETF'] as const;

/**
 * The AV SYMBOL_SEARCH acceptance rule shared by bulk import and partner
 * onboarding: the candidate's symbol equals the request (case-insensitive)
 * and its `matchScore` is exactly 1.0 (string scores like '1.0000' coerce).
 * Extracted verbatim from `bulkImportSymbolsV2`.
 */
export function strictMatchCandidates(
  symbol: string,
  candidates: SvtAvSymbolMatch[],
): SvtAvSymbolMatch[] {
  const wanted = symbol.toUpperCase();
  return candidates.filter((c) => {
    const candSymbol = (c.symbol ?? '').toString().toUpperCase();
    // Number() coerces string scores like '1.0000'; missing/non-numeric → NaN → reject.
    return candSymbol === wanted && Number(c.matchScore ?? 0) === 1.0;
  });
}

/**
 * Prefer US-region candidates when resolving a multi-match. Returns the
 * input unmodified when filtering to `region === 'United States'` would
 * empty the set — non-US-only results stay ambiguous rather than vanishing.
 */
export function preferUSRegion(matches: SvtAvSymbolMatch[]): SvtAvSymbolMatch[] {
  const us = matches.filter((m) => m.region === 'United States');
  return us.length > 0 ? us : matches;
}

/**
 * Outcome of resolving a symbol against AV SYMBOL_SEARCH for onboarding.
 * `avFields` carries the AV doc-field shape to merge onto the tracked-symbol
 * doc; `detail` carries the observed type on UNSUPPORTED_TYPE and the
 * surviving candidate count on AMBIGUOUS_MATCH (ops forensics).
 */
export type OnboardingResolution =
  | { ok: true; avFields: AvSymbol }
  | { ok: false; reason: SymbolAddedFailureReason; detail?: string };

/**
 * Resolve an onboarding request to AV fields or a failure reason:
 * search → strict match → US tiebreak → type allowlist. `search` is the
 * injected AV call so this seam stays pure for tests and the trigger.
 */
export async function resolveSymbolOnboarding(
  symbol: string,
  deps: { search: (keywords: string) => Promise<SvtAvSymbolMatch[]> },
): Promise<OnboardingResolution> {
  const candidates = await deps.search(symbol);
  const matches = preferUSRegion(strictMatchCandidates(symbol, candidates));

  if (matches.length === 0) {
    return { ok: false, reason: 'SYMBOL_NOT_FOUND' };
  }
  if (matches.length > 1) {
    return { ok: false, reason: 'AMBIGUOUS_MATCH', detail: String(matches.length) };
  }

  const best = matches[0];
  if (!(SUPPORTED_SYMBOL_TYPES as readonly string[]).includes(best.type)) {
    return { ok: false, reason: 'UNSUPPORTED_TYPE', detail: best.type };
  }

  return {
    ok: true,
    avFields: {
      symbol: (best.symbol ?? symbol).toString().toUpperCase(),
      name: best.name,
      type: best.type,
      region: best.region,
      marketOpen: best.marketOpen,
      marketClose: best.marketClose,
      timezone: best.timezone,
      currency: best.currency,
      matchScore: best.matchScore,
    },
  };
}
