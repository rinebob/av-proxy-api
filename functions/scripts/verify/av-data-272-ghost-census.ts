/**
 * Verification script for Task #272 — W/M ghost-bar census (read-only).
 *
 * Post-reseed / post-deploy assertion of the one-bar-per-calendar-period
 * invariant across the stored W/M series:
 *
 *  - Weekly: for every year shard under sa-time-series/av-weekly-adjusted,
 *    no two bars share a Monday-anchored calendar week — across shard
 *    boundaries too (straddle-week remnants). Also reports weeks whose only
 *    bar is an interim-labeled straggler in a fully-closed week ("interim
 *    remainder" — signature of a missed period close).
 *  - Monthly: for the all/data doc, no two bars share a calendar month.
 *
 * Read-only against prod. Default scans the full symbol-data universe in
 * chunks; pass --symbol=XYZ to check a single symbol (cheap post-repair
 * spot check).
 *
 * Requires GCLOUD_PROJECT=alpha-vantage-proxy-api + ADC auth with Firestore
 * read on prod. Run manually — not part of run-all.ts.
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-272-ghost-census.ts
 *   npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/av-data-272-ghost-census.ts --symbol=AMCR
 */
import { db } from '../../src/firebase-admin-init';
import { FirestoreCollection } from '@shared/firestore';
import type { CompactBar } from '@shared/alpha-vantage';
import { nextTradingDay, weekStart } from '../../src/v2/common/bar-status/bar-status.service';
import { barDateOf } from '../../src/v2/alpha-vantage/logic/split-math';
import { todayEtDate } from '../../src/v2/alpha-vantage/firestore/av-firestore-utils';

const WEEKLY_COLL = 'sa-time-series/av-weekly-adjusted/years';
const MONTHLY_DOC = 'sa-time-series/av-monthly-adjusted/all/data';

const monthKey = (dStr: string): string => dStr.slice(0, 7);

// weekStart + barDateOf are imported from the writers' own helpers so the
// census enforces the SAME calendar-week/date definition the writers use —
// a divergent local copy would silently stop catching ghosts on drift.
const barDate = barDateOf;

const fmt = (b: CompactBar): string =>
  `${barDate(b)} c=${typeof b.c === 'number' ? b.c.toPrecision(6) : b.c} bs=${b.barStatus ?? '-'}${b.sc ? ` sc=${b.sc}` : ''}`;

interface Finding { symbol: string; kind: string; detail: string }

async function censusSymbol(symbol: string): Promise<Finding[]> {
  const findings: Finding[] = [];
  const today = todayEtDate();

  // Weekly: every year shard, merged + sorted, then consecutive-week scan —
  // catches within-shard dups AND cross-shard straddle remnants.
  const yearsSnap = await db.collection(`${FirestoreCollection.SYMBOL_DATA}/${symbol}/${WEEKLY_COLL}`).get();
  const allWeekly: CompactBar[] = [];
  yearsSnap.forEach((d) => {
    const bars = (d.get('bars') ?? []) as CompactBar[];
    allWeekly.push(...bars);
  });
  allWeekly.sort((a, b) => a.t - b.t);
  for (let i = 1; i < allWeekly.length; i++) {
    const a = barDate(allWeekly[i - 1]);
    const b = barDate(allWeekly[i]);
    if (weekStart(a) === weekStart(b)) {
      findings.push({
        symbol,
        kind: 'weekly-dup',
        detail: `${a} & ${b} share week ${weekStart(a)} | ${fmt(allWeekly[i - 1])} | ${fmt(allWeekly[i])}`,
      });
    }
  }
  // Interim remainder: sole bar of its (fully closed) week whose date is
  // followed by ANOTHER trading day inside that week — i.e. the stored bar
  // is not the week's close and no final sibling exists (missed-close ghost
  // signature). Holiday-shortened weeks (Good Friday etc.) are excluded via
  // the market calendar — their next trading day lands in the following week.
  for (let i = 0; i < allWeekly.length; i++) {
    const d = barDate(allWeekly[i]);
    const wk = weekStart(d);
    const isSoleOfWeek = (i === 0 || weekStart(barDate(allWeekly[i - 1])) !== wk)
      && (i === allWeekly.length - 1 || weekStart(barDate(allWeekly[i + 1])) !== wk);
    const weekClosed = wk < weekStart(today);
    const laterTradingDaySameWeek = weekStart(nextTradingDay(d)) === wk;
    if (isSoleOfWeek && weekClosed && laterTradingDaySameWeek && allWeekly[i].barStatus !== 1) {
      findings.push({
        symbol,
        kind: 'weekly-interim-remainder',
        detail: `${d} sole bar of closed week ${wk}, trading days remain in-week | ${fmt(allWeekly[i])}`,
      });
    }
  }

  // Monthly: consecutive-month dup scan on the all doc.
  const mSnap = await db.doc(`${FirestoreCollection.SYMBOL_DATA}/${symbol}/${MONTHLY_DOC}`).get();
  if (mSnap.exists) {
    const bars = ((mSnap.get('bars') ?? []) as CompactBar[]).slice().sort((a, b) => a.t - b.t);
    for (let i = 1; i < bars.length; i++) {
      const a = barDate(bars[i - 1]);
      const b = barDate(bars[i]);
      if (monthKey(a) === monthKey(b)) {
        findings.push({
          symbol,
          kind: 'monthly-dup',
          detail: `${a} & ${b} share month ${monthKey(a)} | ${fmt(bars[i - 1])} | ${fmt(bars[i])}`,
        });
      }
    }
  }
  return findings;
}

async function main() {
  const symArg = process.argv.find((a) => a.startsWith('--symbol='));
  let symbols: string[];
  if (symArg) {
    symbols = [symArg.split('=')[1].toUpperCase()];
  } else {
    const refs = await db.collection(FirestoreCollection.SYMBOL_DATA).listDocuments();
    symbols = refs.map((r) => r.id);
  }
  console.log(`census: ${symbols.length} symbol(s)`);

  const findings: Finding[] = [];
  const CHUNK = 20;
  let done = 0;
  for (let i = 0; i < symbols.length; i += CHUNK) {
    const batch = symbols.slice(i, i + CHUNK);
    const results = await Promise.all(batch.map(censusSymbol));
    results.forEach((r) => findings.push(...r));
    done += batch.length;
    if (!symArg && done % 200 < CHUNK) console.log(`  …${done}/${symbols.length}`);
  }

  const dupFindings = findings.filter((f) => f.kind.endsWith('-dup'));
  const interimFindings = findings.filter((f) => f.kind === 'weekly-interim-remainder');
  for (const f of findings) console.log(`${f.kind} ${f.symbol}: ${f.detail}`);

  console.log('\n========== Summary ==========');
  console.log(`symbols scanned: ${symbols.length}`);
  console.log(`one-bar-per-period violations (weekly-dup + monthly-dup): ${dupFindings.length}`);
  console.log(`weekly interim remainders (info): ${interimFindings.length}`);

  // Hard gate: dup violations fail the script — they are permanent ghosts
  // until repaired. Interim remainders are informational (holiday-shortened
  // weeks can false-positive).
  if (dupFindings.length > 0) {
    console.error('FAIL: one-bar-per-period invariant violated');
    process.exit(1);
  }
  console.log('=== All verification checks passed ===');
}

main().catch((e) => {
  console.error('Script failed:', e);
  process.exit(1);
});
