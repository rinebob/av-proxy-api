/**
 * getIvMetricsV2 — consumer-facing IV metrics endpoint (Topic #158, Task
 * #180). Sibling surface to `partnerIvMetricsV2` (#172) under the consumer
 * convention: `onRequest` + `withCors` + Firebase `authenticateRequest`.
 *
 * GET ?symbol=&from=&to=&metrics=
 *   - symbol:   required, tracked symbol
 *   - from/to:  required YYYY-MM-DD range (inclusive, 10-year span cap)
 *   - metrics:  optional comma list whitelist-filtered to SYMBOL_METRIC_FIELDS;
 *               unknown names are ignored (lenient), default = all
 *
 * Same param parsing and row assembly as the partner surface via
 * `iv-metrics-query` — one implementation, never diverging.
 *
 * Gating difference vs the partner surface: untracked → 404, but no
 * OPTIONS_NOT_ENABLED check — a disabled symbol simply has no data, and
 * empty rows carry that signal to the app's UI. Callers are browser users
 * of SA's own apps (this repo's App Hosting frontend) signed into this
 * Firebase project — ST/rel-str is a partner-surface (SA OIDC) caller.
 */
import { onRequest, type HttpsOptions } from 'firebase-functions/v2/https';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';

import { HttpMethod } from '@shared/core';
import { FirestoreCollection } from '@shared/firestore';
import { SYMBOL_METRIC_FIELDS, type SymbolMetricsYearDoc } from '@shared/options';

import { db } from '../../../firebase-admin-init';
import { authenticateRequest, createLogger } from '../../utils/utils';
import { withCors } from '../../utils/cors-middleware';
import { HistoricalOptionsErrorCode } from '../../partner/historical-options-request.utils';
import { SymbolMetricsRepository } from '../../symbol-metrics/services/symbol-metrics.repository';
import type { TrackedSymbolDocReader } from '../../historical-options-corpus/services/options-enabled-gate';
import {
  assembleIvMetricsRows,
  IV_METRICS_MAX_RESPONSE_BYTES,
  IV_METRICS_MAX_YEAR_SPAN,
  parseIvMetricsQuery,
  sendIvMetricsError,
} from '../../symbol-metrics/services/iv-metrics-query';

const logger = createLogger('[get-iv-metrics]');

const functionOptions: HttpsOptions = {
  memory: '256MiB',
  maxInstances: 10,
  timeoutSeconds: 60,
};

export interface GetIvMetricsDependencies {
  /** Firebase-auth seam — writes its own 401/403 response on failure. */
  authenticateRequest: typeof authenticateRequest;
  /** Tracked-symbol doc read — gates 404 only (no optionsEnabled check). */
  readTrackedSymbolDoc: TrackedSymbolDocReader;
  /** Year-shard read — SymbolMetricsRepository.readYear in prod. */
  readYear: (symbol: string, year: string | number) => Promise<SymbolMetricsYearDoc | null>;
  now: () => Date;
}

const defaultReadTrackedSymbolDoc: TrackedSymbolDocReader = async (symbol) => {
  const doc = await db.collection(FirestoreCollection.TRACKED_SYMBOLS).doc(symbol).get();
  return doc.exists ? doc.data() : undefined;
};

const getIvMetricsDependencies: GetIvMetricsDependencies = {
  authenticateRequest,
  readTrackedSymbolDoc: defaultReadTrackedSymbolDoc,
  readYear: (symbol, year) => new SymbolMetricsRepository(db).readYear(symbol, year),
  now: () => new Date(),
};

export async function getIvMetricsHandler(
  req: Request,
  res: Response,
  dependencies: GetIvMetricsDependencies = getIvMetricsDependencies,
): Promise<void> {
  const startedAt = dependencies.now().getTime();
  const requestId = randomUUID();

  try {
    if (req.method !== HttpMethod.GET) {
      logger.warn('ivMetrics.method_not_allowed', { requestId, method: req.method, status: 405 });
      sendIvMetricsError(res, 405, HistoricalOptionsErrorCode.METHOD_NOT_ALLOWED, 'Method Not Allowed', dependencies.now);
      return;
    }

    // Firebase auth — the middleware writes the 401/403 response itself.
    const user = await dependencies.authenticateRequest(req, res);
    if (!user) {
      logger.warn('ivMetrics.auth_rejected', { requestId, status: res.statusCode });
      return;
    }

    const parsed = parseIvMetricsQuery(req.query);
    if (!parsed.ok) {
      logger.warn('ivMetrics.invalid_request', { requestId, reason: parsed.reason, status: 400 });
      const message =
        parsed.reason === 'span-exceeded'
          ? `Range spans more than ${IV_METRICS_MAX_YEAR_SPAN} years — narrow the range.`
          : parsed.reason === 'invalid-metrics'
            ? `metrics= accepts only: ${SYMBOL_METRIC_FIELDS.join(', ')}.`
            : 'Invalid request. Provide symbol, from, and to (YYYY-MM-DD, from <= to).';
      sendIvMetricsError(res, 400, HistoricalOptionsErrorCode.BAD_REQUEST, message, dependencies.now);
      return;
    }
    const { symbol, from, to, metrics } = parsed.query;

    const doc = await dependencies.readTrackedSymbolDoc(symbol);
    if (!doc) {
      logger.warn('ivMetrics.symbol_not_tracked', { requestId, symbol, status: 404 });
      sendIvMetricsError(res, 404, HistoricalOptionsErrorCode.NOT_FOUND,
        `Symbol ${symbol} is not in the tracked_symbols collection.`, dependencies.now);
      return;
    }
    // No optionsEnabled gate — consumer reads degrade to empty rows.

    const startYear = Number(from.slice(0, 4));
    const endYear = Number(to.slice(0, 4));
    const yearDocs = await Promise.all(
      Array.from({ length: endYear - startYear + 1 }, (_, i) =>
        dependencies.readYear(symbol, startYear + i)),
    );

    const rows = assembleIvMetricsRows(yearDocs, from, to, metrics);

    const response = {
      ok: true,
      symbol,
      from,
      to,
      metrics,
      rows,
      timestamp: dependencies.now().toISOString(),
      processingTimeMs: dependencies.now().getTime() - startedAt,
    };
    const responseBytes = Buffer.byteLength(JSON.stringify(response), 'utf8');
    if (responseBytes > IV_METRICS_MAX_RESPONSE_BYTES) {
      logger.warn('ivMetrics.response_too_large', { requestId, symbol, responseBytes, status: 413 });
      sendIvMetricsError(res, 413, HistoricalOptionsErrorCode.RESPONSE_TOO_LARGE, 'IV metrics response exceeds the supported response size', dependencies.now);
      return;
    }
    logger.info('ivMetrics.response', {
      requestId, symbol, from, to, rows: rows.length, responseBytes,
      processingTimeMs: response.processingTimeMs,
    });
    res.status(200).json(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : HistoricalOptionsErrorCode.INTERNAL_ERROR;
    logger.error('ivMetrics.error', {
      requestId, error: message, status: 500,
      processingTimeMs: dependencies.now().getTime() - startedAt,
    });
    sendIvMetricsError(res, 500, HistoricalOptionsErrorCode.INTERNAL_ERROR, 'Internal server error', dependencies.now);
  }
}

export const getIvMetricsV2 = onRequest(functionOptions, withCors((req, res) => getIvMetricsHandler(req, res)));
