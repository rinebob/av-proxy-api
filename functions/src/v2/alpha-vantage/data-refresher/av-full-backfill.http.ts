import { defineSecret } from 'firebase-functions/params';
import { onRequest } from 'firebase-functions/v2/https';
import { getFunctions } from 'firebase-admin/functions';

import { AlphaVantageEndpoint } from '@shared/alpha-vantage';
import { betterLogger } from '../../utils/utils';
import { CloudTask } from '../../common/constants';
import { normalizeSymbolList, requireAdminSecret } from '../../common/http-admin';

const fullBackfillAdminSecret = defineSecret('ARCHIVE_FULL_BACKFILL_ADMIN_SECRET');

const log = betterLogger('av.fullBackfill.http');

interface FullBackfillRequestBody {
  marketDate?: string;
  symbols?: string[] | string;
  includeWeekly?: boolean;
  includeMonthly?: boolean;
}

export const triggerFullBackfillJobs = onRequest({
  // This HTTP endpoint is now a thin trigger that enqueues a background
  // Cloud Task to perform the full-backfill enqueue work. The task handler
  // (processFullBackfillRunTask) runs without HTTP timeouts.
  timeoutSeconds: 60,
  secrets: [fullBackfillAdminSecret],
}, async (req, res) => {
  try {
    if (req.method !== 'POST') {
      res.status(405).json({ ok: false, error: 'Method not allowed; use POST' });
      return;
    }

    if (!requireAdminSecret(req, res, fullBackfillAdminSecret)) return;

    const body = (req.body || {}) as FullBackfillRequestBody;

    const rawMarketDate = typeof body.marketDate === 'string' ? body.marketDate.trim() : '';
    const marketDate = rawMarketDate && /^\d{4}-\d{2}-\d{2}$/.test(rawMarketDate) ? rawMarketDate : undefined;

    // Blank string means "not provided" — keep pre-#306 semantics where a
    // whitespace/empty symbols field falls back to the full set.
    const symbols = normalizeSymbolList(
      typeof body.symbols === 'string' && !body.symbols.trim() ? undefined : body.symbols,
    );

    const includeWeekly = typeof body.includeWeekly === 'boolean' ? body.includeWeekly : true;
    const includeMonthly = typeof body.includeMonthly === 'boolean' ? body.includeMonthly : true;

    log.info(
      `trigger_full_backfill.start marketDate=${marketDate || 'auto(et)'} includeWeekly=${includeWeekly} includeMonthly=${includeMonthly} symbols=${
        symbols ? symbols.join(',') : 'ALL'
      }`,
      {
        function: 'triggerFullBackfillJobs',
        marketDate: marketDate || 'auto(et)',
        includeWeekly,
        includeMonthly,
        symbols: symbols || 'ALL',
      } as any,
    );

    const queue = getFunctions().taskQueue(CloudTask.FULL_BACKFILL_RUN);

    const endpointsToRun: AlphaVantageEndpoint[] = [];
    if (includeMonthly) {
      endpointsToRun.push(AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED);
    }
    if (includeWeekly) {
      endpointsToRun.push(AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED);
    }
    // Always include DAILY full-backfill as the base interval.
    endpointsToRun.push(AlphaVantageEndpoint.TIME_SERIES_DAILY_ADJUSTED);

    for (const endpoint of endpointsToRun) {
      await queue.enqueue({
        marketDate,
        symbols,
        endpoint,
      });
    }

    res.status(202).json({
      ok: true,
      enqueued: true,
      marketDate: marketDate || 'auto(et)',
      includeWeekly,
      includeMonthly,
      symbols: symbols || 'ALL',
      endpoints: endpointsToRun,
    });
  } catch (e: any) {
    const msg = String(e?.message || e);
    log.error(`trigger_full_backfill.error error=${msg}`, {
      function: 'triggerFullBackfillJobs',
      error: msg,
    } as any);
    res.status(500).json({ ok: false, error: msg });
  }
});
