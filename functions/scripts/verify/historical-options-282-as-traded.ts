/**
 * Verification: shared/options as-traded-price.utils (Task #282, Topic #3).
 *
 * Reads the REAL prod TQQQ sa-time-series 2022 shard, runs
 * buildAsTradedSeries on the actual stored bars, and confirms the
 * multiply-by-sc reconstruction against the known 2022-01-13 2:1 split
 * (sc=2 on that bar; 2022-01-12 adjusted close 38.17 → as-traded 76.34).
 *
 * Read-only — one Firestore doc read.
 *
 * Usage:
 *   cd functions
 *   GCLOUD_PROJECT=alpha-vantage-proxy-api npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/historical-options-282-as-traded.ts
 */
import { db } from '../../src/firebase-admin-init';
import { buildAsTradedSeries, type UnderlyingBar } from '@shared/options';

let failures = 0;
function check(desc: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${desc}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

async function main(): Promise<void> {
  const snap = await db
    .collection('symbol-data/TQQQ/sa-time-series/av-daily-adjusted/years')
    .doc('2022')
    .get();
  const bars: any[] = snap.data()?.bars ?? snap.data()?.data ?? [];
  check('TQQQ 2022 shard read', bars.length > 200, `bars=${bars.length}`);

  const splitBar = bars.find((b: any) => b.d === '2022-01-13');
  check('2022-01-13 bar carries sc=2', splitBar?.sc === 2, `sc=${splitBar?.sc}`);

  const inputs: UnderlyingBar[] = bars
    .filter((b: any) => b.d >= '2022-01-10' && b.d <= '2022-01-18' && (b.barStatus ?? 1) === 1)
    .map((b: any) => ({
      date: b.d, open: b.o, high: b.h, low: b.l, close: b.c, splitCoefficient: b.sc,
    }));
  const map = buildAsTradedSeries(inputs);

  const pre = map.get('2022-01-12');
  check(
    '2022-01-12 reconstructed to as-traded scale (adjusted ×2)',
    pre !== undefined && Math.abs(pre.c - 38.17 * 2) < 0.01,
    `c=${pre?.c} (adjusted 38.17 → expected ~76.34)`,
  );

  const splitDay = map.get('2022-01-13');
  check(
    'split-day bar keeps post-split scale',
    splitDay !== undefined && Math.abs(splitDay.c - splitBar.c) < 1e-9,
    `c=${splitDay?.c} vs stored ${splitBar?.c}`,
  );

  const post = map.get('2022-01-14');
  check(
    'post-split bar unchanged',
    post !== undefined && Math.abs(post.c - 35.935) < 0.001,
    `c=${post?.c}`,
  );

  if (failures > 0) {
    console.log(`\n${failures} check(s) FAILED`);
    process.exit(1);
  }
  console.log('\nAll checks passed.');
  process.exit(0);
}

main().catch((e) => {
  console.error('FATAL', e instanceof Error ? e.message : e);
  process.exit(1);
});
