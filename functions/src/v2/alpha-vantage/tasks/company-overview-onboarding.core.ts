/**
 * Decision logic for `processCompanyOverviewOnboardingTask`, extracted so the
 * retry/supersede matrix can be driven by tests without Cloud Tasks
 * (Task #299).
 *
 * Contract notes:
 * - **Superseded-doc guard:** the payload's `docCreatedAtMs` (stamped by the
 *   onSymbolAdded trigger, preserved across re-enqueues) is compared against
 *   the doc's `_createdAt` millis. A mismatch means the doc was
 *   delete+recreated under a newer enrollment — this task must drop: the new
 *   `onSymbolAdded` run owns the overview leg. `0`/absent on either side =
 *   "epoch unverifiable" → NOT superseded; a possibly-redundant overview leg
 *   beats silently dropping the only notification a symbol will ever get
 *   (contract pinned with on-symbol-added.core.ts).
 * - **Source pass-through:** the doc's `_source` rides every publish;
 *   absent/empty → key omitted (validator-safe).
 * - **Max-attempts → ready publish:** when attempts run out, the doc still
 *   gets `onboarding_failed` (ops record of the overview leg) but the partner
 *   receives `status:'ready'` + `companyInfoAvailable:false` — the symbol is
 *   usable (D/W/M complete), `_isActive` is never touched.
 * - **Stale-ready tolerance:** a dispatch that lands between the endpoint's
 *   doc read and its delete+recreate commit still sees the OLD doc (epoch
 *   matches) and may write READY + publish `ready` on a doc about to be
 *   replaced. The window is real and non-transactional — accepted as a
 *   contract tolerance: the new enrollment's own trigger re-publishes the
 *   authoritative `ready`, so a partner may see a premature duplicate.
 * - **Publish failures are swallowed** (`safePublish`) after the doc write —
 *   same convention as on-symbol-added.core.ts: the doc is the durable
 *   truth, the publish is best-effort; a retryable throw here would strand
 *   the notification behind the already-ready early return.
 * - **Retry chains are not singletons:** a lost enqueue ACK + Cloud Tasks
 *   retry can fork a second chain at the same `attempt`. Both stay bounded
 *   by `MAX_OVERVIEW_ONBOARDING_ATTEMPTS` and the terminal guards — worst
 *   case is a duplicate overview fetch, never a corrupt doc.
 */
import { FieldValue } from 'firebase-admin/firestore';

import {
  TRACKED_SYMBOL_V2_FIELDS as F,
  TrackedSymbolOnboardingStatus,
} from '@shared/alpha-vantage';

import type { SymbolAddedPayloadV1 } from '../../partner/schemas/symbol-added.schema';
import {
  symbolAddedDocSource,
  symbolAddedReadyPayload,
} from '../../partner/symbol-added-payloads';
import { timestampToMillis } from '../../common/firestore/firestore-like';
import type { DocSnapshotLike } from '../../common/firestore/firestore-like';

/** Maximum re-enqueues before the overview leg gives up. */
export const MAX_OVERVIEW_ONBOARDING_ATTEMPTS = 5;

export interface CompanyOverviewOnboardingPayload {
  symbol: string;
  /** 1-based attempt counter used to bound retries. */
  attempt: number;
  /**
   * Millis of the tracked doc's `_createdAt` at enqueue time (onSymbolAdded
   * trigger stamps it; re-enqueues preserve it). Used by the superseded-doc
   * guard — `0` means "unknown" and disables the comparison. Required in the
   * payload contract, though the core tolerates absent at runtime for tasks
   * enqueued before this field existed.
   */
  docCreatedAtMs: number;
}

export interface CompanyOverviewOnboardingDeps {
  /** Fetch Company Overview for the symbol; resolves true only when data is present. */
  fetchOverview(symbol: string): Promise<boolean>;
  /** Read the tracked-symbols doc (needed for guards + `_source`). */
  getTrackedDoc(): Promise<DocSnapshotLike>;
  /** Merge `fields` onto the tracked-symbol doc. */
  setTrackedDoc(fields: Record<string, unknown>): Promise<unknown>;
  /** Publish the partner `symbol-added` message. */
  publish(payload: SymbolAddedPayloadV1, opts: { symbol: string }): Promise<unknown>;
  /** Re-enqueue this task for the next attempt. */
  enqueue(payload: CompanyOverviewOnboardingPayload): Promise<unknown>;
  logger: {
    info(m: string, meta?: unknown): void;
    warn(m: string, meta?: unknown): void;
    error(m: string, meta?: unknown): void;
  };
}

/**
 * Best-effort publish: logs and swallows failures. The doc state committed
 * just before is the durable truth — rethrowing would (on success) strand
 * the notification behind the already-ready guard, and (at max attempts)
 * burn a pointless Cloud Tasks retry on an already-terminal doc.
 */
async function safePublish(
  deps: CompanyOverviewOnboardingDeps,
  symbol: string,
  payload: SymbolAddedPayloadV1,
): Promise<void> {
  try {
    await deps.publish(payload, { symbol });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.logger.error('companyOverviewOnboarding.publish_failed', { symbol, error: message });
  }
}

/**
 * Runs the overview-retry decision for one dispatched task.
 * `symbol` is expected uppercased by the caller.
 */
export async function companyOverviewOnboardingCore(
  payload: CompanyOverviewOnboardingPayload,
  deps: CompanyOverviewOnboardingDeps,
): Promise<void> {
  const { symbol, attempt = 1, docCreatedAtMs } = payload;
  deps.logger.info('companyOverviewOnboarding.start', { symbol, attempt });

  const doc = await deps.getTrackedDoc();

  // Doc deleted and not yet recreated (delete+recreate re-add race): bail.
  // A merge-write here would resurrect a skeletal zombie doc that the
  // endpoint resolves as tracked-with-no-backfill.
  if (!doc.exists) {
    deps.logger.warn('companyOverviewOnboarding.doc_missing', { symbol, attempt });
    return;
  }

  const data = doc.data() as Record<string, unknown> | undefined;

  // Superseded-doc guard — see file header for the unverifiable-epoch rule.
  const payloadMs = docCreatedAtMs ?? 0;
  const docMs = timestampToMillis(data?.[F.CREATED_AT]);
  if (payloadMs !== 0 && docMs !== 0 && docMs !== payloadMs) {
    deps.logger.warn('companyOverviewOnboarding.superseded_doc_dropped', {
      symbol, attempt, payloadCreatedAtMs: payloadMs, docCreatedAtMs: docMs,
    });
    return;
  }

  // Idempotency: do not reprocess if the symbol is already ready.
  if (data?.[F.ONBOARDING_STATUS] === TrackedSymbolOnboardingStatus.READY) {
    deps.logger.info('companyOverviewOnboarding.already_ready', { symbol, attempt });
    return;
  }

  const source = symbolAddedDocSource(data);

  try {
    const hasData = await deps.fetchOverview(symbol);
    if (!hasData) {
      throw new Error(`Company Overview returned no data for ${symbol}`);
    }

    await deps.setTrackedDoc({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.READY,
      [F.READY_AT]: FieldValue.serverTimestamp(),
    });
    await safePublish(deps, symbol, symbolAddedReadyPayload(symbol, source, true));
    deps.logger.info('companyOverviewOnboarding.success', { symbol });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    deps.logger.error('companyOverviewOnboarding.error', { symbol, attempt, error: errorMessage });

    if (attempt >= MAX_OVERVIEW_ONBOARDING_ATTEMPTS) {
      // Doc records the overview leg's failure; the partner still gets a
      // `ready` event — the symbol is usable (D/W/M complete), just without
      // fundamentals. `_isActive` is deliberately untouched.
      await deps.setTrackedDoc({
        [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.ONBOARDING_FAILED,
        [F.ONBOARDING_FAILED_AT]: FieldValue.serverTimestamp(),
        [F.ONBOARDING_FAILURE_REASON]: `OVERVIEW_FAILED:${errorMessage}`,
      });
      await safePublish(deps, symbol, symbolAddedReadyPayload(symbol, source, false));
      deps.logger.error('companyOverviewOnboarding.max_attempts_reached', { symbol, attempt });
      return;
    }

    try {
      // docCreatedAtMs rides through every re-enqueue so the supersede guard
      // stays armed for the task's whole retry life.
      await deps.enqueue({ symbol, attempt: attempt + 1, docCreatedAtMs });
      deps.logger.info('companyOverviewOnboarding.retry_enqueued', { symbol, nextAttempt: attempt + 1 });
    } catch (enqueueErr) {
      const enqueueErrMessage = enqueueErr instanceof Error ? enqueueErr.message : String(enqueueErr);
      deps.logger.error('companyOverviewOnboarding.retry_enqueue_failed', { symbol, attempt, error: enqueueErrMessage });
      // Surface the failure so Cloud Tasks retries the whole dispatch, giving
      // another chance to enqueue the next attempt.
      throw enqueueErr;
    }
  }
}
