/**
 * Audit: classify every corpus-covered date that lacks a symbol-metrics
 * entry (Topic #158 backfill gap analysis).
 *
 * For each optionsEnabled symbol:
 *   corpus dates  (GCS listing, CorpusDatesService)
 * - metric days   (symbol-metrics/{sym}/years/* days map keys)
 * = missing dates → classified by the sa-time-series bar coverage:
 *     preFirstBar  — before the earliest stored bar (structural: pre-listing
 *                    or ticker-rename era like FB→META)
 *     postLastBar  — after the latest stored bar (structural: delisted/stale)
 *     interleaved  — inside bar range but absent (recoverable: bars backfill
 *                    refetches AV FULL history which may include it)
 *     barPresent   — a bar exists yet no metric entry (corrupt corpus object
 *                    or computer decline — worth eyeballing)
 *
 * Prints a per-symbol table + totals and writes
 * ../.devin/tmp/iv-metrics-gap-audit.csv with one row per missing date.
 *
 * Usage (from functions/):
 *   USE_EMULATOR_SCRIPTS=0 GCLOUD_PROJECT=alpha-vantage-proxy-api \
 *     npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json \
 *     scripts/backfill/audit-iv-metrics-gaps.ts
 *   SYMBOLS=QQQ,META  // limit scope
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../scripts-util').setupEmulator();

import * as admin from 'firebase-admin';
import { writeFileSync, mkdirSync } from 'fs';
import { db } from '../../src/firebase-admin-init';
import { optionsCorpusBucket } from '../../src/v2/historical-options-corpus/types';
import { CorpusDatesService } from '../../src/v2/historical-options-corpus/services/corpus-dates.service';
import { listOptionsEnabledSymbols } from '../../src/v2/historical-options-corpus/services/options-enabled-gate';
import { getSymbolTimeSeriesYearsCollectionPath } from '../../src/v2/common/firestore/firestore-paths';
import { AlphaVantageEndpoint } from '@shared/alpha-vantage';
import { ApiProvider } from '@shared/core';

const env = (k: string) => (process.env[k] ?? '').trim();

interface CompactBarLite { d?: string; t?: number; barStatus?: number }

async function barDates(symbol: string): Promise<Set<string>> {
  const yearsPath = getSymbolTimeSeriesYearsCollectionPath(
    symbol, AlphaVantageEndpoint.TIME_SERIES_DAILY_ADJUSTED, ApiProvider.ALPHA_VANTAGE,
  );
  const snap = await db.collection(yearsPath).get();
  const dates = new Set<string>();
  for (const doc of snap.docs) {
    for (const b of ((doc.data() as { bars?: CompactBarLite[] }).bars ?? [])) {
      if (b.barStatus !== undefined && b.barStatus !== 1) continue;
      const d = b.d ?? (b.t !== undefined ? new Date(b.t).toISOString().slice(0, 10) : undefined);
      if (d) dates.add(d);
    }
  }
  return dates;
}

async function metricDates(symbol: string): Promise<Set<string>> {
  const snap = await db.collection('symbol-metrics').doc(symbol).collection('years').get();
  const dates = new Set<string>();
  for (const doc of snap.docs) {
    for (const d of Object.keys((doc.data() as { days?: Record<string, unknown> }).days ?? {})) {
      dates.add(d);
    }
  }
  return dates;
}

async function main(): Promise<void> {
  const datesService = new CorpusDatesService(admin.storage().bucket(optionsCorpusBucket()));
  const symbols = env('SYMBOLS')
    ? env('SYMBOLS').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
    : (await listOptionsEnabledSymbols()).map((s) => s.toUpperCase()).sort();

  const rows: string[] = ['symbol,date,class'];
  const totals = { corpus: 0, metrics: 0, missing: 0, pre: 0, post: 0, inter: 0, barPresent: 0 };
  const interSymbols = new Set<string>();
  const preBarSymbols = new Set<string>();

  console.log('symbol | corpus | metrics | missing | preFirst | postLast | interleaved | barPresent');
  for (const sym of symbols) {
    const [corpus, metrics, bars] = await Promise.all([
      datesService.listCorpusDates(sym), metricDates(sym), barDates(sym),
    ]);
    const missing = corpus.filter((d) => !metrics.has(d));
    const barList = [...bars].sort();
    const firstBar = barList[0] ?? '';
    const lastBar = barList[barList.length - 1] ?? '';

    let pre = 0, post = 0, inter = 0, barPresent = 0;
    for (const d of missing) {
      if (bars.has(d)) { barPresent++; rows.push(`${sym},${d},barPresent`); continue; }
      if (firstBar && d < firstBar) { pre++; rows.push(`${sym},${d},preFirstBar`); }
      else if (lastBar && d > lastBar) { post++; rows.push(`${sym},${d},postLastBar`); }
      else { inter++; rows.push(`${sym},${d},interleaved`); }
    }

    totals.corpus += corpus.length; totals.metrics += metrics.size; totals.missing += missing.length;
    totals.pre += pre; totals.post += post; totals.inter += inter; totals.barPresent += barPresent;
    if (inter > 0) interSymbols.add(sym);
    if (pre > 0) preBarSymbols.add(sym);
    console.log(`${sym} | ${corpus.length} | ${metrics.size} | ${missing.length} | ${pre} | ${post} | ${inter} | ${barPresent}`);
  }

  console.log('\nTOTALS', JSON.stringify(totals));
  console.log(`interleaved-gap symbols (${interSymbols.size}): ${[...interSymbols].join(',')}`);
  console.log(`preFirstBar symbols (${preBarSymbols.size}): ${[...preBarSymbols].join(',')}`);

  mkdirSync('../.devin/tmp', { recursive: true });
  writeFileSync('../.devin/tmp/iv-metrics-gap-audit.csv', rows.join('\n') + '\n');
  console.log('CSV: ../.devin/tmp/iv-metrics-gap-audit.csv');
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
