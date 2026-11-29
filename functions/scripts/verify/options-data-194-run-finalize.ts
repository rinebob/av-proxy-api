/**
 * Ops + verification script for Task #194 — corpus run-status finalization.
 *
 * Before #194, `options_corpus_runs/{runId}.status` never reached a terminal
 * state after dispatch: runs sat 'in_progress' forever and crashed/abandoned
 * runs left dead pending/in_progress items indistinguishable from live work.
 * The fix has two layers: a worker fast-path (the last terminal item flips
 * the run) and a sweep backstop (reconcileRunFinalization — finalizes drained
 * runs, reaps dead items on stale runs, then finalizes them too).
 *
 * This script censuses every non-terminal run against its item statuses:
 *
 *   DRAINED    zero live items — the finalize fast-path/backstop owns these;
 *              post-deploy they must not accumulate
 *   STALE-DEAD live items + run untouched > 24h — tasks are dead; the sweep
 *              reaps items to 'permanent_failure' + finalizes
 *   LIVE       live items + recent activity — legitimately in flight
 *
 * Modes:
 *   dry       (default, read-only) — census + classification, no writes.
 *   --apply   MUTATING — runs reconcileRunFinalization (status-only writes:
 *             dead items → permanent_failure, runs → completed/failed), then
 *             re-censuses. Post-apply PASS = zero DRAINED + zero STALE-DEAD.
 *             Nothing is re-enqueued.
 *
 * Args:
 *   --stale-hours N   staleness bound (default: 24 — matches the #156
 *                     coverage-report bound)
 *   --max-runs N      cap on runs scanned (default: 50)
 *   --item-cap N      live-item sample cap per run (default: 500)
 *
 * REQUIRES GCLOUD_PROJECT=alpha-vantage-proxy-api + ADC — without it, local
 * ADC resolves the dev project and reads the wrong Firestore.
 *
 * Usage:
 *   cd functions
 *   GCLOUD_PROJECT=alpha-vantage-proxy-api npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/options-data-194-run-finalize.ts [--apply]
 */
import '../../src/firebase-admin-init';
import { db } from '../../src/firebase-admin-init';
import {
  OPTIONS_CORPUS_ITEMS_SUBCOLLECTION,
  OPTIONS_CORPUS_RUNS_COLLECTION,
  type CorpusRunDoc,
} from '../../src/v2/historical-options-corpus/types';
import { CorpusMetadataService } from '../../src/v2/historical-options-corpus/services/corpus-metadata.service';
import {
  NON_TERMINAL_ITEM_STATUSES,
  NON_TERMINAL_RUN_STATUSES,
} from '../../src/v2/historical-options-corpus/services/corpus-run-finalize.service';

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

let failures = 0;
function check(ok: boolean, label: string, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

interface RunCensus {
  runId: string;
  status: string;
  ageHours: number;
  liveItems: number;
  capped: boolean;
  clazz: 'DRAINED' | 'STALE-DEAD' | 'LIVE';
}

async function census(staleMs: number, maxRuns: number, itemCap: number): Promise<RunCensus[]> {
  const snap = await db
    .collection(OPTIONS_CORPUS_RUNS_COLLECTION)
    .where('status', 'in', NON_TERMINAL_RUN_STATUSES)
    .limit(maxRuns)
    .get();

  const now = Date.now();
  const out: RunCensus[] = [];
  for (const doc of snap.docs) {
    const run = doc.data() as CorpusRunDoc;
    const live = await doc.ref
      .collection(OPTIONS_CORPUS_ITEMS_SUBCOLLECTION)
      .where('status', 'in', NON_TERMINAL_ITEM_STATUSES)
      .limit(itemCap)
      .get();
    const updatedAtMs =
      typeof run.updatedAt?.toMillis === 'function' ? run.updatedAt.toMillis() : 0;
    const ageHours = (now - updatedAtMs) / 3_600_000;
    out.push({
      runId: doc.id,
      status: run.status,
      ageHours,
      liveItems: live.size,
      capped: live.size >= itemCap,
      clazz:
        live.size === 0
          ? 'DRAINED'
          : now - updatedAtMs > staleMs
            ? 'STALE-DEAD'
            : 'LIVE',
    });
  }
  return out;
}

function printCensus(rows: RunCensus[]): void {
  for (const r of rows) {
    console.log(
      `  ${r.clazz.padEnd(10)} ${r.runId}  status=${r.status} ` +
        `age=${r.ageHours.toFixed(1)}h liveItems=${r.liveItems}${r.capped ? '+' : ''}`,
    );
  }
  const drained = rows.filter((r) => r.clazz === 'DRAINED').length;
  const stale = rows.filter((r) => r.clazz === 'STALE-DEAD').length;
  const live = rows.filter((r) => r.clazz === 'LIVE').length;
  console.log(`\n  totals — non-terminal runs=${rows.length} DRAINED=${drained} STALE-DEAD=${stale} LIVE=${live}`);
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const staleMs = Number(arg('--stale-hours') ?? 24) * 3_600_000;
  const maxRuns = Number(arg('--max-runs') ?? 50);
  const itemCap = Number(arg('--item-cap') ?? 500);

  console.log(
    `--- Corpus run finalization census (${apply ? 'APPLY' : 'dry'}) ` +
      `stale>${staleMs / 3_600_000}h maxRuns=${maxRuns} ---\n`,
  );

  const before = await census(staleMs, maxRuns, itemCap);
  console.log(`census read — ${before.length} non-terminal run(s)`);
  printCensus(before);

  if (!apply) {
    console.log(
      '\nNOTE: DRAINED/STALE-DEAD rows are pre-deploy legacy runs the backstop ' +
        'will heal — post-deploy, DRAINED must not accumulate. Re-run with --apply to reconcile now.',
    );
  } else {
    const metadata = new CorpusMetadataService();
    const report = await metadata.reconcileRunFinalization({ staleMs, maxRuns });
    console.log(
      `\nreconcileRunFinalization — checked=${report.checked} ` +
        `finalized=${report.finalized} reaped=${report.reaped} ` +
        `failed=${report.failed.length}` +
        (report.failed.length > 0
          ? ` (${report.failed.map((f) => `${f.runId}: ${f.error}`).join('; ')})`
          : ''),
    );

    const after = await census(staleMs, maxRuns, itemCap);
    console.log('\npost-apply census:');
    printCensus(after);
    check(
      after.every((r) => r.clazz === 'LIVE'),
      'post-apply — no DRAINED or STALE-DEAD runs remain',
    );
  }

  if (failures > 0) {
    console.error(`\n--- ${failures} check(s) FAILED ---`);
    process.exit(1);
  }
  console.log('\n--- All checks passed ---');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
