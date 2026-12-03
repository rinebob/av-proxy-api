/**
 * partnerAddTrackedSymbolV2 — partner HTTPS endpoint to enroll a symbol in
 * the tracked universe (Task #297, Thread #275, Topic #274).
 *
 * Auth: SA-only via authenticateServiceAccount (allowlisted Google OIDC
 * SA — ST's service account). Deliberately NO
 * Alpha Vantage secret: the request does zero AV calls; the onSymbolAdded
 * trigger resolves hydration via search-if-unhydrated downstream.
 *
 * POST {symbol, source?} → doc-state matrix (see add-tracked-symbol.core):
 *   no doc / pending / onboarding_failed → recreate-or-create → 202 ACCEPTED
 *   _isActive===true → 200 ALREADY_TRACKED
 *   _isActive===false → 200 REACTIVATED
 * Non-POST (incl. OPTIONS) → 405.
 *
 * Response: {ok:true, symbol, status, timestamp} |
 *           {ok:false, error, code: INVALID_SYMBOL|INVALID_SOURCE|METHOD_NOT_ALLOWED|INTERNAL_ERROR, timestamp}
 */
import { onRequest, type HttpsOptions } from 'firebase-functions/v2/https';
import type { Request, Response } from 'express';

import { db } from '../../firebase-admin-init';
import {
  allowedServiceAccounts,
  authenticateServiceAccount,
  expectedGoogleAudience,
} from './partner-handler-base';
import { addTrackedSymbolCore } from './add-tracked-symbol.core';

const functionOptions: HttpsOptions = {
  memory: '256MiB',
  maxInstances: 10,
  timeoutSeconds: 30,
  secrets: [allowedServiceAccounts, expectedGoogleAudience],
};

async function handler(req: Request, res: Response) {
  try {
    if (req.method !== 'POST') {
      res.status(405).json({ ok: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED', timestamp: new Date().toISOString() });
      return;
    }

    // Server-to-server only: require allowlisted Google OIDC SA token
    const sa = await authenticateServiceAccount(req, res);
    if (!sa) return; // 401/403 already sent

    const body = (req.body ?? {}) as { symbol?: unknown; source?: unknown };
    const result = await addTrackedSymbolCore(
      { symbol: body.symbol, source: body.source },
      { db, logger: console },
    );
    res.status(result.httpStatus).json(result.body);
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'UNKNOWN';
    res.status(500).json({ ok: false, error: message, code: 'INTERNAL_ERROR', timestamp: new Date().toISOString() });
  }
}

export const partnerAddTrackedSymbolV2 = onRequest(functionOptions, handler);
