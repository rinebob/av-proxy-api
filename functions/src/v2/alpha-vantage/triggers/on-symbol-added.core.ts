/**
 * Decision logic for the `onSymbolAdded` Firestore trigger, extracted so the
 * full matrix can be driven by tests without an emulator (Task #298).
 *
 * Contract notes:
 * - **Hydrated docs** (`type` present — bulk-import / legacy writers) take the
 *   legacy path untouched: `resolveOnboarding` is never invoked.
 * - **Unhydrated docs** (minimal docs written by `partnerAddTrackedSymbolV2`,
 *   which deliberately omit AV fields) resolve `type` via AV SYMBOL_SEARCH
 *   first. A failed resolution writes `onboarding_failed` + `_isActive:false`
 *   and publishes `status:'failed'` — the trigger is the only code that can
 *   complete an endpoint-created enrollment, so it owns the terminal state.
 * - **No `pending` dead-end:** a D/W/M interval failure now writes
 *   `onboarding_failed` and publishes `BACKFILL_FAILED` naming the failed
 *   intervals, instead of the legacy `pending` write that stranded symbols.
 * - **`_source` pass-through:** every publish carries `source` when the doc
 *   has `_source`; the key is omitted entirely otherwise.
 * - **`docCreatedAtMs`:** the overview-retry enqueue carries `_createdAt`
 *   millis so the task can drop itself when the doc was delete+recreated
 *   under a newer enrollment. `0` means "enrollment epoch unknown" (doc
 *   lacked `_createdAt` — only pre-existing legacy docs); the task must
 *   treat an unverifiable comparison as NOT superseded and let the
 *   overview leg run — completing a possibly-redundant leg beats silently
 *   dropping the only notification a symbol will ever get.
 * - **Terminal failures are always published:** every failure class —
 *   search reject, search throw, interval failure, retry-enqueue failure —
 *   writes `onboarding_failed` + `_isActive:false` and publishes
 *   `status:'failed'`. No path strands a symbol silently.
 */
import { FieldValue } from 'firebase-admin/firestore';

import {
  AlphaVantageEndpoint,
  OutputSize,
  TRACKED_SYMBOL_V2_FIELDS as F,
  TrackedSymbolOnboardingStatus,
} from '@shared/alpha-vantage';

import {
  AVAILABLE_INTERVALS,
  type SymbolAddedFailureReason,
  type SymbolAddedPayloadV1,
} from '../../partner/schemas/symbol-added.schema';
import type { OnboardingResolution } from '../services/symbol-onboarding.service';
import { isEquitySymbol } from '../utils';

/** Options forwarded to the injected interval-fetch seam. */
export interface EnsureIntervalOptions {
  /** When provided, passes `outputsize` to the AV handler. */
  outputsize?: OutputSize;
  /** When true, skips the fetch if the canonical split-adjusted parent doc exists. */
  skipIfParentExists?: boolean;
}

/** Minimal view of the tracked-symbol document the core reads. */
export interface OnSymbolAddedDoc {
  [key: string]: unknown;
}

export interface OnSymbolAddedDeps {
  /** Fetch one interval's time series; resolves true only on a usable result. */
  ensureInterval(symbol: string, endpoint: AlphaVantageEndpoint, opts: EnsureIntervalOptions): Promise<boolean>;
  /** Fetch Company Overview; resolves true only when the response has data. */
  ensureOverview(symbol: string): Promise<boolean>;
  /** AV SYMBOL_SEARCH resolution for docs lacking `type` (endpoint-created). */
  resolveOnboarding(symbol: string): Promise<OnboardingResolution>;
  /** Enqueue the company-overview retry task. */
  enqueueOverviewRetry(payload: { symbol: string; attempt: number; docCreatedAtMs: number }): Promise<unknown>;
  /** Publish the partner `symbol-added` message. */
  publish(payload: SymbolAddedPayloadV1, opts: { symbol: string }): Promise<unknown>;
  /** Merge `fields` onto the tracked-symbol doc (`set(..., {merge:true})`). */
  setTrackedDoc(fields: Record<string, unknown>): Promise<unknown>;
  /** Ensure the minimal `symbol-data/{symbol}` doc exists after backfill. */
  ensureSymbolDataDoc(symbol: string): Promise<unknown>;
  logger: {
    log(m: string, meta?: unknown): void;
    info(m: string, meta?: unknown): void;
    warn(m: string, meta?: unknown): void;
    error(m: string, meta?: unknown): void;
  };
}

function toMillis(value: unknown): number {
  const ts = value as { toMillis?: () => number } | undefined;
  return typeof ts?.toMillis === 'function' ? ts.toMillis() : 0;
}

function readyPayload(symbol: string, source: string | undefined, companyInfoAvailable: boolean): SymbolAddedPayloadV1 {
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

function failedPayload(symbol: string, reason: SymbolAddedFailureReason, source: string | undefined): SymbolAddedPayloadV1 {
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
 * Publishes and swallows failures: the symbol's persisted state is already
 * correct, so a Pub/Sub outage must not fail the trigger run — the log
 * surfaces the issue for ops.
 */
async function safePublish(
  deps: OnSymbolAddedDeps,
  symbol: string,
  payload: SymbolAddedPayloadV1,
): Promise<void> {
  try {
    await deps.publish(payload, { symbol });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    deps.logger.error(`oSA.c oSA: Failed to publish symbol-added message for ${symbol}: ${errorMessage}`);
  }
}

async function writeOnboardingFailed(
  deps: OnSymbolAddedDeps,
  failureReason: string,
): Promise<void> {
  await deps.setTrackedDoc({
    [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.ONBOARDING_FAILED,
    [F.ONBOARDING_FAILED_AT]: FieldValue.serverTimestamp(),
    [F.ONBOARDING_FAILURE_REASON]: failureReason,
    [F.IS_ACTIVE]: false,
    [F.LAST_UPDATED]: FieldValue.serverTimestamp(),
  });
}

function writeReady(deps: OnSymbolAddedDeps): Promise<unknown> {
  return deps.setTrackedDoc({
    [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.READY,
    [F.READY_AT]: FieldValue.serverTimestamp(),
  });
}

function endLog(deps: OnSymbolAddedDeps, symbol: string, startedAt: number, state: string): void {
  deps.logger.log(`============= END SYMBOL ADD FOR: ${symbol} (${Date.now() - startedAt}ms, state=${state}) =============`);
}

/**
 * Runs the onboarding decision matrix for one tracked-symbol doc creation.
 * `symbol` is the uppercased doc id; `data` is the created doc's snapshot.
 */
export async function onSymbolAddedCore(
  symbol: string,
  data: OnSymbolAddedDoc,
  deps: OnSymbolAddedDeps,
): Promise<void> {
  const startedAt = Date.now();
  deps.logger.log(`============= START SYMBOL ADD FOR: ${symbol} =============`);
  deps.logger.log(`oSA.c oSA: New symbol tracked: ${symbol}`, {
    region: data[F.REGION],
    matchScore: data[F.MATCH_SCORE],
    timestamp: new Date().toISOString(),
  });

  // Empty/whitespace `_source` is treated as absent — the payload validator
  // rejects empty `source`, which would silently drop the publish.
  const rawSource = data[F.SOURCE];
  const source = typeof rawSource === 'string' && rawSource.trim().length > 0 ? rawSource : undefined;

  // Search-if-unhydrated: endpoint-created docs carry no AV fields, so the
  // missing `type` is the signal to resolve via SYMBOL_SEARCH. Hydrated docs
  // skip this seam entirely (regression pin — search is never invoked).
  // `null`/`''`/non-string types are treated as unhydrated too: a doc without
  // a usable type is not hydrated in any meaningful sense.
  const rawType = data[F.TYPE];
  let symbolType = typeof rawType === 'string' && rawType.length > 0 ? rawType : undefined;
  if (symbolType === undefined) {
    // A thrown resolution (AV transport error, malformed response) gets the
    // same terminal treatment as a reject — otherwise the doc strands
    // unhydrated with no status and no publish. The partner-facing reason
    // stays in the published enum; the precise error lands in the doc.
    let resolution: OnboardingResolution;
    try {
      resolution = await deps.resolveOnboarding(symbol);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      await writeOnboardingFailed(deps, `BACKFILL_FAILED:symbol-search: ${errorMessage}`);
      await safePublish(deps, symbol, failedPayload(symbol, 'BACKFILL_FAILED', source));
      deps.logger.error(
        `oSA.c oSA: SYMBOL_SEARCH threw during onboarding resolution for ${symbol}: ${errorMessage}`
      );
      endLog(deps, symbol, startedAt, 'onboarding_failed');
      return;
    }
    if (!resolution.ok) {
      const docReason = resolution.detail ? `${resolution.reason}:${resolution.detail}` : resolution.reason;
      await writeOnboardingFailed(deps, docReason);
      await safePublish(deps, symbol, failedPayload(symbol, resolution.reason, source));
      deps.logger.error(
        `oSA.c oSA: Symbol onboarding resolution failed for ${symbol}: ${docReason}`
      );
      endLog(deps, symbol, startedAt, 'onboarding_failed');
      return;
    }
    await deps.setTrackedDoc({
      ...resolution.avFields,
      [F.LAST_UPDATED]: FieldValue.serverTimestamp(),
    });
    symbolType = resolution.avFields.type;
    deps.logger.info(`oSA.c oSA: Hydrated ${symbol} via SYMBOL_SEARCH (type=${symbolType})`);
  }

  const requiresOverview = isEquitySymbol(symbolType);

  // Fetch each interval independently in parallel; a failure in one does not
  // block the others. Equities also fetch Company Overview in parallel.
  const [dailyOk, weeklyOk, monthlyOk, overviewOk] = await Promise.all([
    deps.ensureInterval(symbol, AlphaVantageEndpoint.TIME_SERIES_DAILY_ADJUSTED, {
      outputsize: OutputSize.FULL,
    }),
    deps.ensureInterval(symbol, AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED, {
      skipIfParentExists: true,
    }),
    deps.ensureInterval(symbol, AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED, {
      skipIfParentExists: true,
    }),
    requiresOverview ? deps.ensureOverview(symbol) : Promise.resolve(true),
  ]);

  const timeSeriesOk = dailyOk && weeklyOk && monthlyOk;
  let demotedToFailed = false;

  if (timeSeriesOk) {
    // Time-series bars themselves are persisted by the AV handlers; this only
    // ensures the minimal symbol-data/{symbol} metadata doc exists.
    await deps.ensureSymbolDataDoc(symbol);

    if (requiresOverview && !overviewOk) {
      // Time-series is ready but fundamentals are not: the retry task owns the
      // overview leg and will publish the notification once it succeeds.
      await deps.setTrackedDoc({
        [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.PRICE_DATA_READY,
      });
      try {
        await deps.enqueueOverviewRetry({
          symbol,
          attempt: 1,
          docCreatedAtMs: toMillis(data[F.CREATED_AT]),
        });
        deps.logger.log(`oSA.c oSA: Enqueued Company Overview retry for ${symbol}`);
      } catch (enqueueErr) {
        // A failed enqueue would strand the doc at price_data_ready forever —
        // the endpoint reads that as ALREADY_TRACKED and the task never
        // arrives to publish `ready`. Fail terminal + loud instead.
        const errorMessage = enqueueErr instanceof Error ? enqueueErr.message : String(enqueueErr);
        deps.logger.error(`oSA.c oSA: Failed to enqueue Company Overview retry for ${symbol}: ${errorMessage}`);
        demotedToFailed = true;
        await writeOnboardingFailed(deps, `BACKFILL_FAILED:overview-enqueue: ${errorMessage}`);
        await safePublish(deps, symbol, failedPayload(symbol, 'BACKFILL_FAILED', source));
      }
    } else {
      // Non-equity (no overview leg) or equity with overview already fetched.
      await writeReady(deps);
      await safePublish(deps, symbol, readyPayload(symbol, source, requiresOverview));
      deps.logger.log(`oSA.c oSA: Successfully initialized D/W/M adjusted time series${requiresOverview ? ' and Company Overview' : ''} for symbol: ${symbol}`);
    }
  } else {
    // Terminal failure — the legacy `pending` write stranded the symbol with
    // no publish, so partners could never learn the enrollment failed.
    const failed = [
      dailyOk ? null : 'daily',
      weeklyOk ? null : 'weekly',
      monthlyOk ? null : 'monthly',
    ].filter((s): s is string => s !== null);
    await writeOnboardingFailed(deps, `BACKFILL_FAILED:${failed.join(',')}`);
    await safePublish(deps, symbol, failedPayload(symbol, 'BACKFILL_FAILED', source));
    deps.logger.error(
      `oSA.c oSA: Symbol onboarding failed for ${symbol}. ` +
      `daily=${dailyOk} weekly=${weeklyOk} monthly=${monthlyOk}`
    );
  }

  const readyState = !timeSeriesOk || demotedToFailed
    ? 'onboarding_failed'
    : requiresOverview
      ? (overviewOk ? 'ready' : 'price_data_ready')
      : 'ready';
  endLog(deps, symbol, startedAt, readyState);
}
