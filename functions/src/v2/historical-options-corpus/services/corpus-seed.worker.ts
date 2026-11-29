import { AlphaVantageUpstreamError, AlphaVantageUpstreamErrorCategory } from '../../alpha-vantage/utils';
import { OPTIONS_CORPUS_FLOOR_DATE, corpusItemKey, type CorpusSeedPayload } from '../types';
import { chainSanityCounts } from './chain-sanity';
import type { MetricBuildResult } from '../../symbol-metrics/build.service';
import type { RankBuildResult } from '../../symbol-metrics/rank-build.service';
import type { CorpusMetadataService } from './corpus-metadata.service';
import type { GcsCorpusAdapter } from './gcs-corpus-adapter.service';
import type { HistoricalOptionsRetrievalService } from './historical-options-retrieval.service';

export const MAX_CORPUS_SEED_ATTEMPTS = 3;

export type SeedWorkerResult =
  | { status: 'skipped'; reason: string }
  | { status: 'stored'; gcsPath: string; bytes: number; sha256: string; apiCalls: number }
  | { status: 'retry_enqueued'; nextAttempt: number }
  | { status: 'permanent_failure'; error: string };

export interface SeedWorkerDependencies {
  /**
   * Curation gate (Task #150): resolves true only when the symbol's
   * tracked-symbol doc has `optionsEnabled === true`. Checked first so a
   * disabled or unknown symbol consumes zero AV calls and writes no metadata.
   */
  isOptionsEnabled: (symbol: string) => Promise<boolean>;
  retrieval: HistoricalOptionsRetrievalService;
  gcs: GcsCorpusAdapter;
  metadata: CorpusMetadataService;
  enqueueTask: (payload: CorpusSeedPayload) => Promise<void>;
  maxAttempts: number;
  logger: (message: string, meta?: Record<string, unknown>) => void;
  /**
   * Optional callback invoked after a corpus item is confirmed stored (or was
   * already present in GCS). Used to piggyback a time-series build task enqueue
   * without blocking the seed result. Errors are logged and swallowed.
   */
  onSeedSuccess?: (symbol: string, date: string) => Promise<void>;
  /**
   * Optional symbol-metrics build seam (Task #171): invoked wherever the
   * corpus object is confirmed present — fresh write AND alreadyExists hits —
   * so re-seeding a date recomputes its metrics. The service reads the chain
   * back via gcs.readItem itself (the gcs-hit path skips the AV fetch, so the
   * chain isn't in memory here). Errors are warn-logged and swallowed — a
   * metric failure never retries or fails the seed.
   */
  metrics?: { computeForDate(symbol: string, date: string): Promise<MetricBuildResult> };
  /**
   * Optional second-order rank pass (Task #188, Thread #163): runs AFTER the
   * metrics pass wherever the corpus object is confirmed present — it reads
   * the symbol's trailing IV30 rows and merge-writes rank fields onto the
   * same day entry plus iv-rank-latest when the date is newest. Warn-swallowed
   * like the metrics seam; a rank failure never retries or fails the seed.
   */
  rankMetrics?: { computeRankForDate(symbol: string, date: string): Promise<RankBuildResult> };
}

/**
 * Idempotent seed worker for a single symbol+date corpus item.
 *
 * 1. Checks GCS for an existing, valid item; if found, skips without an AV call.
 * 2. Otherwise fetches from Alpha Vantage using the shared throttle.
 * 3. Writes a versioned, gzipped, immutable object to GCS.
 * 4. Records durable metadata in Firestore.
 * 5. On failure, either re-enqueues a retry or marks the item as permanently failed.
 */
export async function seedCorpusItem(
  payload: CorpusSeedPayload,
  deps: SeedWorkerDependencies,
): Promise<SeedWorkerResult> {
  const { runId, symbol, date, attempt } = payload;
  const key = corpusItemKey(payload);

  deps.logger('seed.start', { runId, symbol, date, attempt });

  if (date < OPTIONS_CORPUS_FLOOR_DATE) {
    deps.logger('seed.skip.pre-floor', { runId, symbol, date });
    // Terminal 'skipped' status + completion increment — same pattern as the
    // options-disabled gate — so planned runs don't wedge on pending items.
    await deps.metadata.setItemFailure(runId, key, 'pre-floor', 'skipped');
    await deps.metadata.incrementCompleted(runId, 0);
    await tryFinalizeRun(deps, runId);
    return { status: 'skipped', reason: 'pre-floor' };
  }

  if (!(await deps.isOptionsEnabled(symbol))) {
    deps.logger('seed.skip.options-disabled', { runId, symbol, date });
    // Terminal status + completion increment so planned runs can't wedge
    // with permanently 'pending' items when a symbol is disabled mid-run
    // (or a stale/manual task arrives for a disabled symbol).
    await deps.metadata.setItemFailure(runId, key, 'options-disabled', 'skipped');
    await deps.metadata.incrementCompleted(runId, 0);
    await tryFinalizeRun(deps, runId);
    return { status: 'skipped', reason: 'options-disabled' };
  }

  const existing = await deps.metadata.getItemDoc(runId, key);
  if (existing?.status === 'success') {
    deps.logger('seed.skip.already-recorded', { runId, symbol, date });
    // The object is confirmed present — a failed ts-build enqueue or metrics
    // compute on the earlier dispatch would otherwise never heal within this
    // run. Both callbacks are idempotent.
    await notifySeedSuccess(deps, symbol, date);
    await computeSymbolMetrics(deps, symbol, date);
    // Redundant-but-free drain check — re-heals a run whose earlier finalize
    // was warn-swallowed without waiting on the sweep backstop.
    await tryFinalizeRun(deps, runId);
    return { status: 'skipped', reason: 'already-recorded' };
  }

  // Idempotency: if a valid object already exists in GCS, do not call AV again.
  // Task #227 forceRefetch bypasses this check — the reconciler dispatches it
  // for flagged (suspect) objects that otherwise count as covered forever.
  // Task #227: an upstream-confirmed thin chain short-circuits even under
  // forceRefetch — stray/manual dispatches must not refetch it forever.
  const storedMetadata = await deps.gcs.getMetadata(symbol, date);
  if (storedMetadata && (!payload.forceRefetch || storedMetadata.chainFlagConfirmed)) {
    deps.logger('seed.skip.gcs-hit', { runId, symbol, date });
    // # Reason: notifySeedSuccess is intentionally called here even though the
    // corpus item already existed. The ts-build builder is idempotent (reads
    // existing JSONL, merges, deduplicates by date), so a redundant enqueue
    // produces the same output as a single run. This avoids a separate GCS
    // check for the time-series file.
    await recordPresentAndFanout(deps, payload, {
      gcsPath: storedMetadata.gcsPath,
      sha256: storedMetadata.sha256,
      bytes: storedMetadata.bytes,
      generation: storedMetadata.generation,
      apiCalls: 0,
    });
    return { status: 'skipped', reason: 'gcs-hit' };
  }

  await deps.metadata.touchItem(runId, key, 'in_progress');

  try {
    // Throttling is owned by the retrieval service; the worker does not add a
    // second wait so a shared throttle instance paces the AV request rate.
    const { response, analysis } = await deps.retrieval.fetch({ symbol, date });
    const chain = chainSanityCounts(response);

    if (storedMetadata && payload.forceRefetch && chain.flag) {
      // Refetch reproduced the flag — upstream-confirmed thin/malformed chain.
      // Keep the original object (still-suspect data doesn't churn storage)
      // and stamp flag+confirmed so the object stays reconciler-visible as a
      // thin chain even if it was never flag-stamped before.
      await deps.gcs.markChainConfirmed(symbol, date, chain.flag);
      deps.logger('seed.chain-confirmed', { runId, symbol, date, ...chain });
      await recordPresentAndFanout(deps, payload, {
        gcsPath: storedMetadata.gcsPath,
        sha256: storedMetadata.sha256,
        bytes: storedMetadata.bytes,
        generation: storedMetadata.generation,
        apiCalls: 1,
        chain,
        chainFlagConfirmed: true,
      });
      return {
        status: 'stored',
        gcsPath: storedMetadata.gcsPath,
        bytes: storedMetadata.bytes,
        sha256: storedMetadata.sha256,
        apiCalls: 1,
      };
    }

    // A healthy forceRefetch replaces the suspect object (conditional write
    // would 412 against it); a delete-then-write gap self-heals on the next
    // reconcile because the date then reads as a real coverage gap.
    if (storedMetadata) {
      await deps.gcs.deleteItem(symbol, date);
    }
    const writeResult = await deps.gcs.writeItem(symbol, date, response, analysis, payload.kind);

    if (chain.flag) {
      deps.logger('seed.chain-flag', { runId, symbol, date, ...chain });
    }
    deps.logger('seed.stored', {
      runId,
      symbol,
      date,
      gcsPath: writeResult.gcsPath,
      bytes: writeResult.bytes,
      alreadyExists: writeResult.alreadyExists,
    });
    await recordPresentAndFanout(deps, payload, {
      gcsPath: writeResult.gcsPath,
      sha256: writeResult.sha256,
      bytes: writeResult.bytes,
      generation: writeResult.generation,
      apiCalls: 1,
      chain,
    });

    return {
      status: 'stored',
      gcsPath: writeResult.gcsPath,
      bytes: writeResult.bytes,
      sha256: writeResult.sha256,
      apiCalls: 1,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.logger('seed.error', { runId, symbol, date, attempt, error: message });

    const retryable = isCorpusSeedRetryable(error);

    if (!retryable || attempt >= deps.maxAttempts) {
      await deps.metadata.setItemFailure(runId, key, message, 'permanent_failure');
      await deps.metadata.incrementFailed(runId);
      await tryFinalizeRun(deps, runId);
      return { status: 'permanent_failure', error: message };
    }

    const nextAttempt = attempt + 1;
    await deps.metadata.setItemFailure(runId, key, message, 'failure');
    // If this enqueue throws, the item stays 'failure' with no retry pending —
    // the Cloud Task's own retry reprocesses it, and if that is also lost the
    // sweep reaper reaps it as 'run-abandoned'.
    await deps.enqueueTask({
      runId, symbol, date, attempt: nextAttempt, kind: payload.kind,
      forceRefetch: payload.forceRefetch,
    });
    return { status: 'retry_enqueued', nextAttempt };
  }
}

/**
 * Shared confirmed-present tail (Task #227): run-item success + completion
 * increment + ts-build/metrics fanout. Every path that confirms the corpus
 * object is present — gcs-hit, chain-confirmed, fresh store — runs the same
 * sequence so a future post-success seam can't be wired into only some of
 * them.
 */
async function recordPresentAndFanout(
  deps: SeedWorkerDependencies,
  payload: CorpusSeedPayload,
  details: Parameters<CorpusMetadataService['setItemSuccess']>[2],
): Promise<void> {
  await deps.metadata.setItemSuccess(payload.runId, corpusItemKey(payload), details);
  await deps.metadata.incrementCompleted(payload.runId, details.apiCalls);
  await tryFinalizeRun(deps, payload.runId);
  await notifySeedSuccess(deps, payload.symbol, payload.date);
  await computeSymbolMetrics(deps, payload.symbol, payload.date);
}

/**
 * Task #194 drain check (worker fast-path): the last terminal item flips the
 * run to 'completed'/'failed'. Called on every terminal path — NOT on the
 * retry path, whose 'failure' item is still live (its re-enqueued task flips
 * it back to 'in_progress'). Errors warn-swallow: a missed finalize is healed
 * by the sweep backstop and must never retry or fail the seed.
 */
async function tryFinalizeRun(deps: SeedWorkerDependencies, runId: string): Promise<void> {
  try {
    await deps.metadata.finalizeRunIfDrained(runId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.logger('seed.finalize.error', { runId, error: message });
  }
}

/**
 * Fires the onSeedSuccess callback if provided. Errors are logged and swallowed
 * so that a failed time-series enqueue never causes the seed task to report failure.
 */
async function notifySeedSuccess(deps: SeedWorkerDependencies, symbol: string, date: string): Promise<void> {
  if (!deps.onSeedSuccess) return;
  try {
    await deps.onSeedSuccess(symbol, date);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.logger('seed.onSeedSuccess.error', { symbol, date, error: message });
  }
}

/**
 * Runs the symbol-metrics compute for the confirmed-present date. Errors are
 * logged and swallowed so a metric failure never causes the seed to retry or
 * report failure (metrics are healable on the next seed of the same date).
 */
async function computeSymbolMetrics(deps: SeedWorkerDependencies, symbol: string, date: string): Promise<void> {
  if (!deps.metrics && !deps.rankMetrics) return;
  // Re-check enabled — a mid-flight disable (iv-rank-latest delete) must not
  // be followed by a metric/rank write that re-creates the screener doc;
  // a re-disable is a no-op so nothing else would clean it up.
  if (!(await deps.isOptionsEnabled(symbol))) {
    deps.logger('seed.metrics.skip.disabled', { symbol, date });
    return;
  }
  if (deps.metrics) {
    try {
      // Surface the outcome — a systematically missing close would otherwise
      // leave deterministic skips completely invisible.
      const result = await deps.metrics.computeForDate(symbol, date);
      deps.logger(result.written ? 'seed.metrics.written' : 'seed.metrics.skipped', {
        symbol,
        date,
        fields: result.fields,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.logger('seed.metrics.error', { symbol, date, error: message });
    }
  }
  if (deps.rankMetrics) {
    try {
      const result = await deps.rankMetrics.computeRankForDate(symbol, date);
      deps.logger(result.written ? 'seed.rank.written' : 'seed.rank.skipped', {
        symbol,
        date,
        fields: result.fields,
        latestUpdated: result.latestUpdated,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.logger('seed.rank.error', { symbol, date, error: message });
    }
  }
}

/**
 * Determines whether a seed failure should be retried.
 *
 * Rate limits and timeouts are always retried. Broad upstream errors are also
 * retried because AV occasionally returns transient 5xx-style payloads.
 */
export function isCorpusSeedRetryable(error: unknown): boolean {
  if (error instanceof AlphaVantageUpstreamError) {
    return (
      error.category === AlphaVantageUpstreamErrorCategory.RATE_LIMITED ||
      error.category === AlphaVantageUpstreamErrorCategory.TIMEOUT ||
      error.category === AlphaVantageUpstreamErrorCategory.UPSTREAM_ERROR
    );
  }
  // Non-AV failures (GCS write errors, response validation errors, etc.) are
  // treated as terminal; they will not be fixed by repeating the same request.
  return false;
}
