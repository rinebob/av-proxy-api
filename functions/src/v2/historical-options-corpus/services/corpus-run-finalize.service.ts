import type { Firestore } from 'firebase-admin/firestore';

import { FieldValue } from '../../../firebase-admin-init';
import {
  OPTIONS_CORPUS_ITEMS_SUBCOLLECTION,
  OPTIONS_CORPUS_RUNS_COLLECTION,
  type CorpusItemDoc,
  type CorpusRunDoc,
} from '../types';
import type { CorpusMetadataService } from './corpus-metadata.service';

/**
 * Item statuses that can still transition. 'failure' is non-terminal: the seed
 * worker writes it alongside a re-enqueued retry (the retried task flips the
 * item back to 'in_progress'). Everything else is terminal.
 */
export const NON_TERMINAL_ITEM_STATUSES: CorpusItemDoc['status'][] = [
  'pending',
  'in_progress',
  'failure',
];

/** Terminal item statuses that mean the item's work is done — a run is
 *  'failed' only when zero items landed here. */
export const SUCCEEDED_ITEM_STATUSES: CorpusItemDoc['status'][] = ['success', 'skipped'];

/** Run statuses the finalization sweep scans — completed/failed are settled. */
export const NON_TERMINAL_RUN_STATUSES: CorpusRunDoc['status'][] = ['planned', 'in_progress'];

/** Cap on non-terminal runs scanned per sweep pass; overflow self-heals next pass. */
const RECONCILE_RUN_MAX_RUNS = 50;

/**
 * Items reaped per write batch: 499 item writes + 1 run-doc counter write =
 * the 500-op Firestore batch maximum.
 */
const REAP_ITEM_BATCH_SIZE = 499;

/**
 * Total dead items reaped per run per pass; a run exceeding this stays
 * non-terminal (its `updatedAt` is deliberately NOT bumped by reaping, so it
 * remains stale and the next pass continues immediately).
 */
const RECONCILE_RUN_MAX_REAP_PER_RUN = 5000;

/**
 * A non-terminal run is stale once `staleMs` passes without a counter bump.
 * Cloud Tasks retries resolve in minutes, so 24h (the #156 coverage-report
 * staleness bound) guarantees no live work remains.
 */
export const RUN_FINALIZE_STALE_MS = 24 * 60 * 60 * 1000;

/** Outcome of a reconcileRunFinalization sweep pass. */
export interface RunFinalizeReport {
  /** Non-terminal runs examined. */
  checked: number;
  /** Runs flipped to 'completed'/'failed'. */
  finalized: number;
  /** Dead pending/in_progress/failure items reaped to 'permanent_failure'. */
  reaped: number;
  /** Per-run failures — one poison run never aborts the pass. */
  failed: { runId: string; error: string }[];
}

/**
 * Task #194: run lifecycle finalization, split from CorpusMetadataService
 * (the item/run CRUD owner) to keep both files focused.
 *
 * Item statuses are the source of truth for every decision here — run
 * counters (`failedItems`/`completedItems`) are non-idempotent increments
 * that drift under crashed workers and duplicate task deliveries, so they
 * are observability only and never decide a run's terminal status.
 */
export class CorpusRunFinalizeService {
  constructor(private readonly metadata: CorpusMetadataService) {}

  private get firestore(): Firestore {
    return this.metadata.firestore;
  }

  private itemsRef(runId: string) {
    return this.metadata
      .runRef(runId)
      .collection(OPTIONS_CORPUS_ITEMS_SUBCOLLECTION);
  }

  /**
   * Worker fast-path: flips the run to 'completed' once every item is
   * terminal — 'failed' only when NO item succeeded or skipped (mixed results
   * still 'completed'; the counters carry the detail). A dryRun run is never
   * 'failed' — its items are plan bookkeeping, never dispatched work.
   * Returns the resulting status, or undefined while items remain live.
   * Idempotent: concurrent last-item writes converge on the same status, and
   * already-terminal runs are returned unchanged.
   */
  async finalizeRunIfDrained(runId: string): Promise<CorpusRunDoc['status'] | undefined> {
    const live = await this.itemsRef(runId)
      .where('status', 'in', NON_TERMINAL_ITEM_STATUSES)
      .limit(1)
      .get();
    if (!live.empty) return undefined;

    const run = await this.metadata.getRunDoc(runId);
    if (!run || run.status === 'completed' || run.status === 'failed') return run?.status;
    if (run.dryRun || run.totalItems === 0) {
      await this.metadata.markRunStatus(runId, 'completed');
      return 'completed';
    }
    const succeeded = await this.itemsRef(runId)
      .where('status', 'in', SUCCEEDED_ITEM_STATUSES)
      .limit(1)
      .get();
    const status = succeeded.empty ? 'failed' : 'completed';
    await this.metadata.markRunStatus(runId, status);
    return status;
  }

  /**
   * Sweep backstop: scans non-terminal runs and (a) finalizes ones whose
   * items are all terminal — covers a worker that crashed after its last
   * item write but before the fast-path check — and (b) reaps dead items on
   * stale runs (pending/in_progress/failure → 'permanent_failure' with error
   * 'run-abandoned'), then finalizes them under the same status rule. A stale
   * run's items can never drain — their tasks are long dead — so reaping
   * them is what lets the run close. Status-only: nothing is re-enqueued.
   *
   * Reaping writes `lastReapedAt`, never `updatedAt` — reaping must not
   * count as liveness evidence or a partially-reaped run would skip every
   * other pass. Per-run errors are isolated and reported; a poison run
   * cannot stall the rest of the scan.
   */
  async reconcileRunFinalization(options: {
    staleMs: number;
    maxRuns?: number;
    maxReapPerRun?: number;
  }): Promise<RunFinalizeReport> {
    const snap = await this.firestore
      .collection(OPTIONS_CORPUS_RUNS_COLLECTION)
      .where('status', 'in', NON_TERMINAL_RUN_STATUSES)
      .limit(options.maxRuns ?? RECONCILE_RUN_MAX_RUNS)
      .get();

    const report: RunFinalizeReport = {
      checked: snap.size,
      finalized: 0,
      reaped: 0,
      failed: [],
    };
    const now = Date.now();
    const maxReap = options.maxReapPerRun ?? RECONCILE_RUN_MAX_REAP_PER_RUN;

    for (const runDoc of snap.docs) {
      const runId = runDoc.id;
      try {
        if ((await this.finalizeRunIfDrained(runId)) !== undefined) {
          report.finalized += 1;
          continue;
        }

        const run = runDoc.data() as CorpusRunDoc;
        const updatedAtMs = timestampMs(run.updatedAt);
        if (now - updatedAtMs <= options.staleMs) continue;

        // Re-read before reaping — a worker counter bump between the snapshot
        // and now means the run revived and its items are live after all.
        const freshMs = timestampMs((await this.metadata.getRunDoc(runId))?.updatedAt);
        if (now - freshMs <= options.staleMs) continue;

        report.reaped += await this.reapDeadItems(runId, now, options.staleMs, maxReap);

        if ((await this.finalizeRunIfDrained(runId)) !== undefined) {
          report.finalized += 1;
        }
      } catch (e) {
        report.failed.push({ runId, error: e instanceof Error ? e.message : String(e) });
      }
    }

    return report;
  }

  /**
   * Reaps dead items on one stale run in batches until drained or the per-run
   * budget is exhausted. Items with a fresh `attemptedAt` (a stray live task
   * on a paused-queue-resume edge) are skipped. Returns the reap count.
   */
  private async reapDeadItems(
    runId: string,
    now: number,
    staleMs: number,
    maxReap: number,
  ): Promise<number> {
    let scanned = 0;
    let reaped = 0;
    while (scanned < maxReap) {
      const dead = await this.itemsRef(runId)
        .where('status', 'in', NON_TERMINAL_ITEM_STATUSES)
        .limit(Math.min(REAP_ITEM_BATCH_SIZE, maxReap - scanned))
        .get();
      if (dead.empty) break;
      scanned += dead.size;

      const batch = this.firestore.batch();
      let batchCount = 0;
      for (const deadItem of dead.docs) {
        const data = deadItem.data() as CorpusItemDoc;
        const touchedMs = timestampMs(data.attemptedAt);
        if (touchedMs > 0 && now - touchedMs <= staleMs) continue;
        batch.set(
          deadItem.ref,
          {
            status: 'permanent_failure',
            error: 'run-abandoned',
            completedAt: FieldValue.serverTimestamp(),
          },
          { merge: true },
        );
        batchCount += 1;
      }
      batch.update(this.metadata.runRef(runId), {
        failedItems: FieldValue.increment(batchCount),
        lastReapedAt: FieldValue.serverTimestamp(),
      } as any);
      await batch.commit();
      reaped += batchCount;

      if (dead.size < REAP_ITEM_BATCH_SIZE) break;
    }
    return reaped;
  }
}

function timestampMs(value: { toMillis?: () => number } | undefined): number {
  return typeof value?.toMillis === 'function' ? value.toMillis() : 0;
}
