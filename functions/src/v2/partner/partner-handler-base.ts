/**
 * Shared infrastructure for partner HTTPS endpoint handlers.
 *
 * Extracts the common boilerplate (secrets, GCS adapter factory, allowed symbols)
 * that was duplicated across every partner endpoint file.
 */

import type { Bucket } from '@google-cloud/storage';
import { getStorage } from 'firebase-admin/storage';
import type { Response } from 'express';

import { TRACKED_SYMBOL_V2_FIELDS } from '@shared/alpha-vantage';

import { GcsTimeSeriesAdapter } from '../historical-options-corpus/services/gcs-time-series-adapter.service';
import { optionsTimeSeriesBucket } from '../historical-options-corpus/types';
import {
  defaultTrackedSymbolDocReader,
  type TrackedSymbolDocReader,
} from '../historical-options-corpus/services/options-enabled-gate';
import { sendPartnerError as emitPartnerError } from '../utils/partner-envelope.utils';
import { HistoricalOptionsErrorCode } from './historical-options-request.utils';

// ── Secrets + SA-only auth ──────────────────────────────────────────────────
// Single declaration site is auth.ts — re-exported here so migrated handlers
// mount secrets and call the SA gate from one module.
export { allowedServiceAccounts, expectedGoogleAudience } from '../utils/auth';
export { authenticateServiceAccount } from '../utils/auth';
export type { ServiceAccountPrincipal, ServiceAccountAuthDeps } from '../utils/auth';

// ── GCS adapter factory ─────────────────────────────────────────────────────

export interface GcsAdapterPair {
  adapter: GcsTimeSeriesAdapter;
  bucket: Bucket;
}

/**
 * Creates a `GcsAdapterPair` for the time-series bucket — `OPTIONS_TIME_SERIES_BUCKET`
 * env override or the fixed prod bucket default.
 */
export function defaultGetGcs(): GcsAdapterPair {
  const bucket = getStorage().bucket(optionsTimeSeriesBucket());
  return { adapter: new GcsTimeSeriesAdapter(bucket), bucket };
}

// ── Partner error envelope ───────────────────────────────────────────────────

/**
 * Canonical partner error emitter — `{ ok: false, error, code, timestamp }`.
 * Replaces the private copies scattered across partner handlers; emits no
 * CORS headers (partner surface is server-to-server).
 */
export function sendPartnerError(
  res: Response,
  status: number,
  code: HistoricalOptionsErrorCode,
  message: string,
  now: () => Date,
): void {
  emitPartnerError(res, status, code, message, now);
}

// ── requireOptionsEnabled gate ───────────────────────────────────────────────

/** Injectable seams for requireOptionsEnabled. */
export interface OptionsEnabledGateDeps {
  /** Tracked-symbol doc read — defaults to the Firestore tracked_symbols read. */
  readTrackedSymbolDoc?: TrackedSymbolDocReader;
  now?: () => Date;
}

/**
 * The one options-enabled gate for the partner surface (Thread #291, Task #305).
 * Answers "is this symbol options-enabled" once: untracked → 404 NOT_FOUND,
 * `optionsEnabled !== true` → 403 OPTIONS_NOT_ENABLED. Replaces per-handler
 * gate reads, static ALLOWED_SYMBOLS lists, and tracked-only gating.
 * Returns true when the request may proceed; otherwise the error is already sent.
 */
export async function requireOptionsEnabled(
  symbol: string,
  res: Response,
  deps: OptionsEnabledGateDeps = {},
): Promise<boolean> {
  const readDoc = deps.readTrackedSymbolDoc ?? defaultTrackedSymbolDocReader;
  const now = deps.now ?? (() => new Date());
  const normalized = symbol.toUpperCase();

  const doc = await readDoc(normalized);
  if (!doc) {
    sendPartnerError(res, 404, HistoricalOptionsErrorCode.NOT_FOUND,
      `Symbol ${normalized} is not in the tracked_symbols collection.`, now);
    return false;
  }
  if (doc[TRACKED_SYMBOL_V2_FIELDS.OPTIONS_ENABLED] !== true) {
    sendPartnerError(res, 403, HistoricalOptionsErrorCode.OPTIONS_NOT_ENABLED,
      `Options metrics are not enabled for ${normalized}.`, now);
    return false;
  }
  return true;
}
