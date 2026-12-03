/**
 * Shared `partner-symbol-added` payload builders for the two producer cores
 * (`on-symbol-added` trigger + `company-overview-onboarding` task). Keeping
 * the shapes in one module prevents validator-sensitive drift — e.g. the
 * `source` omission rule (empty/whitespace `_source` must never reach the
 * payload, `validateSymbolAddedPayload` rejects it).
 */
import { TRACKED_SYMBOL_V2_FIELDS as F } from '@shared/alpha-vantage';

import {
  AVAILABLE_INTERVALS,
  type SymbolAddedFailureReason,
  type SymbolAddedPayloadV1,
} from './schemas/symbol-added.schema';

/**
 * `status:'ready'` payload. `companyInfoAvailable` is true only when Company
 * Overview fundamentals were fetched and denormalized; `source` is omitted
 * entirely when undefined.
 */
export function symbolAddedReadyPayload(
  symbol: string,
  source: string | undefined,
  companyInfoAvailable: boolean,
): SymbolAddedPayloadV1 {
  return {
    version: 'v1',
    symbols: [symbol],
    addedAtUTC: new Date().toISOString(),
    status: 'ready',
    availableIntervals: AVAILABLE_INTERVALS,
    companyInfoAvailable,
    ...(source !== undefined ? { source } : {}),
  };
}

/**
 * `status:'failed'` payload — `failureReason` from the published enum,
 * `availableIntervals` must stay empty per the validator.
 */
export function symbolAddedFailedPayload(
  symbol: string,
  reason: SymbolAddedFailureReason,
  source: string | undefined,
): SymbolAddedPayloadV1 {
  return {
    version: 'v1',
    symbols: [symbol],
    addedAtUTC: new Date().toISOString(),
    status: 'failed',
    failureReason: reason,
    availableIntervals: [],
    ...(source !== undefined ? { source } : {}),
  };
}

/**
 * Extract the partner attribution from a tracked-symbols doc's `_source`.
 * Empty/whitespace values are treated as absent — the payload validator
 * rejects empty `source`, which would silently drop the publish.
 */
export function symbolAddedDocSource(
  data: Record<string, unknown> | undefined,
): string | undefined {
  const raw = data?.[F.SOURCE];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : undefined;
}
