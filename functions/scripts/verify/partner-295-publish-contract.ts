/**
 * Verification script for Task #295 — partner-symbol-added publish contract.
 *
 * Verifies the compiled shared package and the schema module the publish seam
 * enforces at runtime:
 * - `TRACKED_SYMBOL_V2_FIELDS.SOURCE` exists on the compiled package and a
 *   `TrackedSymbolV2` carrying `_source` assembles + survives JSON round-trip.
 * - `validateSymbolAddedPayload` enforces the extended v1 contract: ready
 *   requires non-empty intervals and no failureReason; failed requires a
 *   known failureReason and empty intervals; source validated when present.
 *
 * Read-only — no writes, no credentials needed. Exercises the real compiled
 * @shared package and the real schema module imported from src (the same
 * module publishSymbolAddedBatch calls on every publish).
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json \
 *     scripts/verify/partner-295-publish-contract.ts
 */
import { TRACKED_SYMBOL_V2_FIELDS } from '@shared/alpha-vantage';
import type { TrackedSymbolV2 } from '@shared/alpha-vantage';
import {
  AVAILABLE_INTERVALS,
  SYMBOL_ADDED_FAILURE_REASONS,
  validateSymbolAddedPayload,
  type SymbolAddedPayloadV1,
} from '../../src/v2/partner/schemas/symbol-added.schema';

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  console.log(`PASS: ${msg}`);
}

function assertThrows(fn: () => unknown, pattern: RegExp, msg: string): void {
  try {
    fn();
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (pattern.test(m)) {
      console.log(`PASS: ${msg} (threw: ${m.slice(0, 80)})`);
      return;
    }
    console.error(`FAIL: ${msg} — threw unexpected error: ${m}`);
    process.exit(1);
  }
  console.error(`FAIL: ${msg} — did not throw`);
  process.exit(1);
}

function main(): void {
  console.log('--- Verifying partner-symbol-added publish contract (Task #295) ---\n');

  // Stage 1: shared doc fields (compiled @shared)
  assert(
    (TRACKED_SYMBOL_V2_FIELDS as Record<string, string>).SOURCE === '_source',
    `TRACKED_SYMBOL_V2_FIELDS.SOURCE = '${(TRACKED_SYMBOL_V2_FIELDS as Record<string, string>).SOURCE}'`,
  );

  const doc: TrackedSymbolV2 = {
    symbol: 'XLF',
    name: 'Financial Select Sector SPDR Fund',
    type: 'ETF',
    region: 'United States',
    marketOpen: '09:30',
    marketClose: '16:00',
    timezone: 'UTC-04',
    currency: 'USD',
    matchScore: '1.0000',
    _createdAt: new Date(),
    _lastUpdated: new Date(),
    _isActive: true,
    _source: 'manual-add',
    optionsEnabled: false,
    optionsEnabledHistory: [],
  };
  const roundTripped = JSON.parse(JSON.stringify(doc)) as TrackedSymbolV2;
  assert(
    roundTripped._source === 'manual-add',
    'TrackedSymbolV2 with _source assembles and survives JSON round-trip',
  );

  // Stage 2: failure-reason contract constant
  const EXPECTED_REASONS = ['SYMBOL_NOT_FOUND', 'UNSUPPORTED_TYPE', 'AMBIGUOUS_MATCH', 'BACKFILL_FAILED'];
  assert(
    JSON.stringify([...SYMBOL_ADDED_FAILURE_REASONS]) === JSON.stringify(EXPECTED_REASONS),
    `SYMBOL_ADDED_FAILURE_REASONS = ${SYMBOL_ADDED_FAILURE_REASONS.join(', ')}`,
  );

  // Stage 3: validator — ready contract (regression)
  const ready: SymbolAddedPayloadV1 = {
    version: 'v1',
    symbols: ['NVDA'],
    addedAtUTC: new Date().toISOString(),
    status: 'ready',
    availableIntervals: AVAILABLE_INTERVALS,
    companyInfoAvailable: true,
  };
  assert(validateSymbolAddedPayload(ready).status === 'ready', 'ready payload validates');
  assert(
    validateSymbolAddedPayload({ ...ready, source: 'manual-add' }).source === 'manual-add',
    'ready payload carries source pass-through',
  );
  assertThrows(
    () => validateSymbolAddedPayload({ ...ready, availableIntervals: [] }),
    /availableIntervals/,
    'ready + empty intervals throws',
  );
  assertThrows(
    () => validateSymbolAddedPayload({ ...ready, failureReason: 'BACKFILL_FAILED' }),
    /failureReason/,
    'ready + failureReason throws',
  );

  // Stage 4: validator — failed contract
  for (const reason of SYMBOL_ADDED_FAILURE_REASONS) {
    const failed = validateSymbolAddedPayload({
      ...ready,
      status: 'failed',
      availableIntervals: [],
      companyInfoAvailable: false,
      failureReason: reason,
    });
    assert(
      failed.status === 'failed' && failed.failureReason === reason,
      `failed + ${reason} validates with empty intervals`,
    );
  }
  assertThrows(
    () =>
      validateSymbolAddedPayload({
        ...ready,
        status: 'failed',
        availableIntervals: [],
      }),
    /failureReason/,
    'failed without failureReason throws',
  );
  assertThrows(
    () =>
      validateSymbolAddedPayload({
        ...ready,
        status: 'failed',
        availableIntervals: AVAILABLE_INTERVALS,
        failureReason: 'BACKFILL_FAILED',
      }),
    /availableIntervals/,
    'failed + populated intervals throws',
  );

  console.log('\n=== All verification checks passed ===');
}

main();
