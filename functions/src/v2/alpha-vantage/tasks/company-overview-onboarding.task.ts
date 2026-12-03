import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { getFunctions } from 'firebase-admin/functions';

import { db } from '../../../firebase-admin-init';
import { AlphaVantageEndpoint } from '@shared/alpha-vantage';
import { FirestoreCollection } from '@shared/firestore';

import { CloudTask } from '../../common/constants';
import { CLOUD_TASKS_RATE_LIMITS } from '../jobs/job-config';
import { AlphaVantageHandlerFactory } from '../alpha-vantage-factory';
import { HealthMetricsService } from '../../health-metrics/health-metrics.service';
import { RefreshStatus, RefreshTrigger } from '@shared/firestore';
import { publishSymbolAddedBatch } from '../../partner/symbol-added.publisher';
import { betterLogger, type BetterLogPayload } from '../../utils/utils';
import {
  companyOverviewOnboardingCore,
  type CompanyOverviewOnboardingDeps,
  type CompanyOverviewOnboardingPayload,
} from './company-overview-onboarding.core';

const logger = betterLogger('av.companyOverviewOnboarding');

const baseLogFor = (symbol: string): BetterLogPayload => ({
  function: 'pCOOT',
  symbol,
  endpoint: AlphaVantageEndpoint.OVERVIEW,
});

/**
 * Fetch Company Overview for a single symbol.
 *
 * - Returns true only if the AV response contains data.
 * - Records a health metric for the attempt.
 */
async function ensureCompanyOverview(
  symbol: string,
  hms: HealthMetricsService,
): Promise<boolean> {
  const startedAt = Date.now();
  try {
    const handler = AlphaVantageHandlerFactory.createHandler(AlphaVantageEndpoint.OVERVIEW);
    const response = await handler.fetch({ symbol, datatype: 'json' });
    const hasData = response?.data && Object.keys(response.data).length > 0;

    await hms.recordSymbolRefresh(
      AlphaVantageEndpoint.OVERVIEW,
      symbol,
      hasData ? RefreshStatus.SUCCESS : RefreshStatus.FAILURE,
      Date.now() - startedAt,
      hasData ? undefined : 'Empty company overview response',
      { trigger: RefreshTrigger.SYMBOL_ADDED }
    );

    if (!hasData) {
      logger.warn('companyOverviewOnboarding.fetch_empty', baseLogFor(symbol));
      return false;
    }

    return true;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error('companyOverviewOnboarding.fetch_error', { ...baseLogFor(symbol), error: errorMessage });
    // Preserve the real error — the core carries it into the failure path
    // (retry bounding / `_onboardingFailureReason`).
    throw error;
  }
}

/**
 * Cloud Task worker that retries fetching Company Overview for a newly tracked
 * equity symbol after D/W/M time-series are already in place.
 *
 * Thin shell over `companyOverviewOnboardingCore` — wires the AV fetch,
 * Firestore, task-queue, and publish seams; guards, retry bounding, and the
 * max-attempts publish all live in the core. On success the symbol is marked
 * `ready` and `partner-symbol-added` is published; attempts are bounded by
 * `MAX_OVERVIEW_ONBOARDING_ATTEMPTS`, after which the doc records
 * `onboarding_failed` and the partner still receives `ready` +
 * `companyInfoAvailable:false` (the symbol remains usable).
 */
export const processCompanyOverviewOnboardingTask = onTaskDispatched<CompanyOverviewOnboardingPayload>(
  {
    // Dispatch-level retries cover transient enqueue/publish infra faults the
    // core surfaces via throw (attempt count itself is bounded in the core by
    // MAX_OVERVIEW_ONBOARDING_ATTEMPTS, not here).
    retryConfig: { maxAttempts: 5 },
    rateLimits: CLOUD_TASKS_RATE_LIMITS,
    memory: '512MiB',
    secrets: ['ALPHAVANTAGE_API_KEY'],
  },
  async (req) => {
    const { symbol, attempt = 1 } = req.data;
    const symbolUpper = symbol.toUpperCase();
    const trackedRef = db.collection(FirestoreCollection.TRACKED_SYMBOLS).doc(symbolUpper);
    const hms = new HealthMetricsService();

    const deps: CompanyOverviewOnboardingDeps = {
      fetchOverview: (s) => ensureCompanyOverview(s, hms),
      getTrackedDoc: () => trackedRef.get(),
      setTrackedDoc: (fields) => trackedRef.set(fields, { merge: true }),
      publish: (payload, opts) => publishSymbolAddedBatch(payload, opts),
      enqueue: (payload) =>
        getFunctions().taskQueue(CloudTask.FETCH_COMPANY_OVERVIEW_ONBOARDING).enqueue(payload),
      logger: {
        info: (m, meta) => logger.info(m, { ...baseLogFor(symbolUpper), ...(meta as BetterLogPayload) }),
        warn: (m, meta) => logger.warn(m, { ...baseLogFor(symbolUpper), ...(meta as BetterLogPayload) }),
        error: (m, meta) => logger.error(m, { ...baseLogFor(symbolUpper), ...(meta as BetterLogPayload) }),
      },
    };

    await companyOverviewOnboardingCore(
      { ...req.data, symbol: symbolUpper, attempt },
      deps,
    );
  }
);
