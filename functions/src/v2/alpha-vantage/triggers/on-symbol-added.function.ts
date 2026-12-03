import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { getFunctions } from 'firebase-admin/functions';
import { db, FieldValue } from '../../../firebase-admin-init';

import {
  AlphaVantageEndpoint,
  type SvtAvSymbolMatch,
} from '@shared/alpha-vantage';
import { FirestoreCollection, RefreshTrigger, RefreshStatus } from '@shared/firestore';
import { ApiProvider } from '@shared/core';

import { CloudTask } from '../../common/constants';
import { AlphaVantageHandlerFactory } from '../alpha-vantage-factory';
import { HealthMetricsService } from '../../health-metrics/health-metrics.service';
import { getSymbolTimeSeriesDocPath } from '../../common/firestore/firestore-paths';
import { publishSymbolAddedBatch } from '../../partner/symbol-added.publisher';
import { resolveSymbolOnboarding } from '../services/symbol-onboarding.service';
import {
  onSymbolAddedCore,
  type EnsureIntervalOptions,
  type OnSymbolAddedDeps,
} from './on-symbol-added.core';

/**
 * Fetch time-series data for a single symbol/interval.
 *
 * - If `skipIfParentExists` is true and the canonical `sa-time-series` parent doc
 *   already exists, returns true without making an AV call.
 * - Otherwise creates the appropriate AV handler, calls `fetch`, records a health
 *   metric on success, and returns true/false to indicate outcome.
 */
async function ensureIntervalData(
  symbol: string,
  endpoint: AlphaVantageEndpoint,
  hms: HealthMetricsService,
  options: EnsureIntervalOptions = {},
): Promise<boolean> {
  if (options.skipIfParentExists) {
    const parentPath = getSymbolTimeSeriesDocPath(
      symbol,
      endpoint,
      ApiProvider.ALPHA_VANTAGE,
      true, // isSplitAdjusted -> sa-time-series
    );
    const parentRef = db.doc(parentPath);
    const parentSnap = await parentRef.get();
    if (parentSnap.exists) {
      console.log(`oSA.f oSA: ${endpoint} time-series already present for ${symbol}, skipping full-history backfill.`);
      return true;
    }
  }

  const startedAt = Date.now();
  try {
    console.log(`oSA.f oSA: Starting ${endpoint} fetch for symbol: ${symbol}`);
    const handler = AlphaVantageHandlerFactory.createHandler(endpoint);
    const fetchParams: { symbol: string; datatype: string; outputsize?: string } = {
      symbol,
      datatype: 'json',
    };
    if (options.outputsize) {
      fetchParams.outputsize = options.outputsize;
    }
    await handler.fetch(fetchParams);

    await hms.recordSymbolRefresh(
      endpoint,
      symbol,
      RefreshStatus.SUCCESS,
      Date.now() - startedAt,
      undefined,
      { trigger: RefreshTrigger.SYMBOL_ADDED }
    );

    console.log(`oSA.f oSA: Completed ${endpoint} fetch for ${symbol} in ${Date.now() - startedAt}ms`);
    return true;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`oSA.f oSA: Error fetching ${endpoint} for ${symbol}: ${errorMessage}`);
    return false;
  }
}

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
    console.log(`oSA.f oSA: Starting OVERVIEW fetch for symbol: ${symbol}`);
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
      console.warn(`oSA.f oSA: OVERVIEW returned no data for ${symbol}`);
      return false;
    }

    console.log(`oSA.f oSA: Completed OVERVIEW fetch for symbol: ${symbol} in ${Date.now() - startedAt}ms`);
    return true;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`oSA.f oSA: Error fetching OVERVIEW for ${symbol}: ${errorMessage}`);
    return false;
  }
}

/**
 * Cloud Function that triggers when a new symbol is added to the tracked-symbols collection.
 * Thin shell over `onSymbolAddedCore` — wires the real AV-fetch, Firestore,
 * task-queue, publish, and search seams; all decision logic lives in the core.
 */
export const onSymbolAdded = onDocumentCreated(
  {
    document: `${FirestoreCollection.TRACKED_SYMBOLS}/{symbol}`,
    secrets: ['ALPHAVANTAGE_API_KEY'],
    memory: '1GiB',
  },
  async (event) => {
    const symbol = event.params.symbol.toUpperCase();
    const symbolData = event.data?.data();

    if (!symbolData) {
      console.error('oSA.f oSA: No data found for symbol:', symbol);
      return;
    }

    const hms = new HealthMetricsService();
    const trackedRef = db.collection(FirestoreCollection.TRACKED_SYMBOLS).doc(symbol);

    const deps: OnSymbolAddedDeps = {
      ensureInterval: (s, endpoint, opts) => ensureIntervalData(s, endpoint, hms, opts),
      ensureOverview: (s) => ensureCompanyOverview(s, hms),
      resolveOnboarding: (s) =>
        resolveSymbolOnboarding(s, {
          search: async (keywords) => {
            const handler = AlphaVantageHandlerFactory.createHandler(AlphaVantageEndpoint.SYMBOL_SEARCH);
            const result = await handler.fetch({ keywords });
            // AvSymbolSearchHandler.fetch returns SvtAvSymbolMatch[] directly.
            return Array.isArray(result) ? (result as SvtAvSymbolMatch[]) : [];
          },
        }),
      enqueueOverviewRetry: (payload) =>
        getFunctions().taskQueue(CloudTask.FETCH_COMPANY_OVERVIEW_ONBOARDING).enqueue(payload),
      publish: (payload, opts) => publishSymbolAddedBatch(payload, opts),
      setTrackedDoc: (fields) => trackedRef.set(fields, { merge: true }),
      ensureSymbolDataDoc: async (s) => {
        const symbolDocRef = db.doc(`${FirestoreCollection.SYMBOL_DATA}/${s}`);
        await symbolDocRef.set(
          {
            createdAt: FieldValue.serverTimestamp(),
            createdBy: 'on-symbol-added',
          },
          { merge: true },
        );
      },
      logger: console,
    };

    await onSymbolAddedCore(symbol, symbolData, deps);
  }
);
