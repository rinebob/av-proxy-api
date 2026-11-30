import { TimeSeriesInterval } from '@shared/alpha-vantage';

/**
 * Standard intervals available immediately after a symbol is onboarded.
 */
export const AVAILABLE_INTERVALS = [
  TimeSeriesInterval.DAILY,
  TimeSeriesInterval.WEEKLY,
  TimeSeriesInterval.MONTHLY,
];

/**
 * Machine-readable failure reasons carried by `status:'failed'` publishes
 * (Topic #274 — partner symbol onboarding).
 */
export const SYMBOL_ADDED_FAILURE_REASONS = [
  'SYMBOL_NOT_FOUND',
  'UNSUPPORTED_TYPE',
  'AMBIGUOUS_MATCH',
  'BACKFILL_FAILED',
] as const;
export type SymbolAddedFailureReason = (typeof SYMBOL_ADDED_FAILURE_REASONS)[number];

/**
 * Payload for the `partner-symbol-added` Pub/Sub channel.
 */
export interface SymbolAddedPayloadV1 {
  version: 'v1';
  symbols: string[];
  addedAtUTC: string;
  status: 'ready' | 'failed';
  /** Required non-empty when `status:'ready'`; must be empty when `status:'failed'`. */
  availableIntervals: TimeSeriesInterval[];
  /**
   * True when Company Overview fundamentals have been fetched and denormalized
   * into the tracked-symbols document. False or omitted for non-equity symbols.
   */
  companyInfoAvailable?: boolean;
  /** Required when `status:'failed'`; forbidden on `ready`. */
  failureReason?: SymbolAddedFailureReason;
  /** Pass-through of the caller's `source` from the add request (doc `_source`). */
  source?: string;
}

/**
 * Validates that a payload conforms to the partner-symbol-added v1 contract.
 *
 * Throws if the payload is structurally invalid. This is intentionally strict
 * so consumers receive a consistent message shape.
 */
export function validateSymbolAddedPayload(payload: unknown): SymbolAddedPayloadV1 {
  if (!payload || typeof payload !== 'object') {
    throw new Error('SymbolAddedPayloadV1 must be an object');
  }

  const p = payload as Partial<SymbolAddedPayloadV1>;

  if (p.version !== 'v1') {
    throw new Error(`Unsupported SymbolAddedPayloadV1 version: ${p.version}`);
  }

  if (p.status !== 'ready' && p.status !== 'failed') {
    throw new Error(`Unsupported SymbolAddedPayloadV1 status: ${p.status}`);
  }

  if (!Array.isArray(p.symbols) || p.symbols.length === 0 || !p.symbols.every((s) => typeof s === 'string' && s.length > 0)) {
    throw new Error('SymbolAddedPayloadV1.symbols must be a non-empty array of non-empty strings');
  }

  if (typeof p.addedAtUTC !== 'string' || !p.addedAtUTC) {
    throw new Error('SymbolAddedPayloadV1.addedAtUTC must be a non-empty ISO-8601 string');
  }

  const validIntervals = Object.values(TimeSeriesInterval);
  const intervalsOk =
    Array.isArray(p.availableIntervals) &&
    p.availableIntervals.every((interval) => validIntervals.includes(interval as TimeSeriesInterval));
  const intervalCountOk =
    p.status === 'failed'
      ? p.availableIntervals?.length === 0
      : (p.availableIntervals?.length ?? 0) > 0;
  if (!intervalsOk || !intervalCountOk) {
    throw new Error(
      `SymbolAddedPayloadV1.availableIntervals must be ${p.status === 'failed' ? 'empty' : 'non-empty'} ` +
      `when status is '${p.status}' and contain only ${validIntervals.join(', ')}`,
    );
  }

  if (p.companyInfoAvailable !== undefined && typeof p.companyInfoAvailable !== 'boolean') {
    throw new Error('SymbolAddedPayloadV1.companyInfoAvailable must be a boolean when provided');
  }

  if (p.status === 'failed') {
    if (!p.failureReason || !(SYMBOL_ADDED_FAILURE_REASONS as readonly string[]).includes(p.failureReason)) {
      throw new Error(`SymbolAddedPayloadV1.failureReason must be one of ${SYMBOL_ADDED_FAILURE_REASONS.join(', ')} when status is 'failed'`);
    }
  } else if (p.failureReason !== undefined) {
    throw new Error('SymbolAddedPayloadV1.failureReason must be omitted unless status is \'failed\'');
  }

  if (p.source !== undefined && (typeof p.source !== 'string' || p.source.length === 0)) {
    throw new Error('SymbolAddedPayloadV1.source must be a non-empty string when provided');
  }

  return p as SymbolAddedPayloadV1;
}
