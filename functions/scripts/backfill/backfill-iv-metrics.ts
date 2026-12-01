/**
 * Backfill: compute symbol-metrics (IV time series) + rank fields over every
 * EXISTING corpus date, per options-enabled symbol (Topic #158 PRD user
 * story #5 — "covered dates equal the set of corpus snapshot dates").
 *
 * Why this exists: MetricBuildService.computeForDate only fires inside the
 * corpus seed worker, so metrics accrued solely on dates seeded/re-seeded
 * since #158 shipped. The pilot enqueue path cannot serve as the backfill —
 * it only dispatches tasks for MISSING corpus items. This script walks the
 * corpus directly (listCorpusDates) and runs the same production compute +
 * rank services per covered date. Zero AV calls: GCS chain read +
 * sa-time-series close-bar read + Firestore merge writes only. Idempotent —
 * re-running overwrites the same days.{date} entries.
 *
 * Usage (from functions/):
 *   SYMBOLS=QQQ npx ts-node -r tsconfig-paths/register ./scripts/backfill/backfill-iv-metrics.ts
 *   # all options-enabled symbols:
 *   npx ts-node -r tsconfig-paths/register ./scripts/backfill/backfill-iv-metrics.ts
 *
 * Env:
 *   SYMBOLS      comma list; default = all tracked_symbols where optionsEnabled==true
 *   EXCLUDE      comma list dropped from the resolved symbol set
 *   SINCE/UNTIL  YYYY-MM-DD bounds on corpus dates (inclusive)
 *   CONCURRENCY  parallel computes (default 8)
 *   DRY_RUN=1    enumerate + count only, no writes
 *   SKIP_RANK=1  metrics pass only
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../scripts-util').setupEmulator();

import * as admin from 'firebase-admin';
import { db } from '../../src/firebase-admin-init';
import { optionsCorpusBucket } from '../../src/v2/historical-options-corpus/types';
import { CorpusDatesService } from '../../src/v2/historical-options-corpus/services/corpus-dates.service';
import { GcsCorpusAdapter } from '../../src/v2/historical-options-corpus/services/gcs-corpus-adapter.service';
import { DailyAdjustedReader } from '../../src/v2/swing-set/services/daily-adjusted-reader.service';
import { MetricBuildService } from '../../src/v2/symbol-metrics/build.service';
import { RankBuildService } from '../../src/v2/symbol-metrics/rank-build.service';
import { SymbolMetricsRepository } from '../../src/v2/symbol-metrics/services/symbol-metrics.repository';
import { IvRankLatestRepository } from '../../src/v2/symbol-metrics/services/iv-rank-latest.repository';
import { listOptionsEnabledSymbols } from '../../src/v2/historical-options-corpus/services/options-enabled-gate';

const env = (k: string) => (process.env[k] ?? '').trim();
const CONCURRENCY = Math.max(1, Number(env('CONCURRENCY')) || 8);
const DRY_RUN = env('DRY_RUN') === '1';
const SKIP_RANK = env('SKIP_RANK') === '1';
const SINCE = env('SINCE');
const UNTIL = env('UNTIL');

async function pool<T>(items: readonly T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const item = items[i++];
        await fn(item);
      }
    }),
  );
}

async function main(): Promise<void> {
  const bucket = admin.storage().bucket(optionsCorpusBucket());
  const datesService = new CorpusDatesService(bucket);
  const repo = new SymbolMetricsRepository(db);
  const metrics = new MetricBuildService({
    gcs: new GcsCorpusAdapter(bucket),
    bars: new DailyAdjustedReader(db),
    repo,
  });
  const rank = new RankBuildService({ repo, latest: new IvRankLatestRepository(db) });

  const exclude = new Set(
    env('EXCLUDE').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
  );
  const symbols = (env('SYMBOLS')
    ? env('SYMBOLS').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
    : (await listOptionsEnabledSymbols()).map((s) => s.toUpperCase())
  ).filter((s) => !exclude.has(s));

  console.log(`[iv-metrics-backfill] ${symbols.length} symbols, concurrency=${CONCURRENCY}, dryRun=${DRY_RUN}, skipRank=${SKIP_RANK}`);

  let grandCovered = 0, grandWritten = 0, grandSkipped = 0, grandRanked = 0;
  const t0 = Date.now();

  for (const sym of symbols) {
    let dates = await datesService.listCorpusDates(sym);
    if (SINCE) dates = dates.filter((d) => d >= SINCE);
    if (UNTIL) dates = dates.filter((d) => d <= UNTIL);
    if (!dates.length) {
      console.log(`[iv-metrics-backfill] ${sym}: no covered dates`);
      continue;
    }

    let written = 0, skipped = 0, ranked = 0, done = 0;
    if (!DRY_RUN) {
      await pool(dates, CONCURRENCY, async (date) => {
        try {
          const r = await metrics.computeForDate(sym, date);
          r.written ? written++ : skipped++;
        } catch (e) {
          skipped++;
          console.warn(`[iv-metrics-backfill] ${sym} ${date} compute error: ${(e as Error).message}`);
        }
        if (++done % 100 === 0) console.log(`[iv-metrics-backfill] ${sym}: ${done}/${dates.length} (${written} written)`);
      });
    }

    if (!DRY_RUN && !SKIP_RANK) {
      done = 0;
      await pool(dates, CONCURRENCY, async (date) => {
        try {
          const r = await rank.computeRankForDate(sym, date);
          if (r.written) ranked++;
        } catch (e) {
          console.warn(`[iv-metrics-backfill] ${sym} ${date} rank error: ${(e as Error).message}`);
        }
        if (++done % 100 === 0) console.log(`[iv-metrics-backfill] ${sym} rank: ${done}/${dates.length}`);
      });
    }

    grandCovered += dates.length; grandWritten += written; grandSkipped += skipped; grandRanked += ranked;
    console.log(
      `[iv-metrics-backfill] ${sym}: covered=${dates.length} ` +
      `${DRY_RUN ? '' : `written=${written} skipped=${skipped} ranked=${ranked} `}` +
      `range=${dates[0]}..${dates[dates.length - 1]}`,
    );
  }

  console.log(
    `[iv-metrics-backfill] DONE in ${((Date.now() - t0) / 60000).toFixed(1)}m — ` +
    `covered=${grandCovered} written=${grandWritten} skipped=${grandSkipped} ranked=${grandRanked}`,
  );
}

main().catch((e) => {
  console.error('[iv-metrics-backfill] FATAL', e);
  process.exit(1);
});
