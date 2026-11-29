import type { Firestore } from 'firebase-admin/firestore';

import { CorpusMetadataService } from '../../../src/v2/historical-options-corpus/services/corpus-metadata.service';
import type { CorpusRunPlan } from '../../../src/v2/historical-options-corpus/services/corpus-metadata.service';
import {
  OPTIONS_CORPUS_RUNS_COLLECTION,
  type CorpusItemStatus,
} from '../../../src/v2/historical-options-corpus/types';

function isIncrementValue(value: any): boolean {
  return typeof value === 'object' && value !== null && 'operand' in value && typeof value.operand === 'number';
}

function createFakeFirestore(): Firestore {
  const docs = new Map<string, any>();

  const applyMerge = (path: string, data: any) => {
    const existing = docs.get(path) ?? {};
    const merged: Record<string, any> = { ...existing };
    for (const [key, value] of Object.entries(data) as Array<[string, any]>) {
      if (isIncrementValue(value)) {
        merged[key] = (Number(merged[key]) || 0) + value.operand;
      } else {
        merged[key] = value;
      }
    }
    docs.set(path, merged);
  };

  const createDocRef = (path: string) => ({
    path,
    collection: (id: string) => createCollectionRef(`${path}/${id}`),
    get: jest.fn().mockImplementation(async () => {
      const data = docs.get(path);
      return { exists: data !== undefined, data: () => data };
    }),
    set: jest.fn().mockImplementation(async (data: any) => {
      docs.set(path, { ...(docs.get(path) ?? {}), ...data });
    }),
    update: jest.fn().mockImplementation(async (data: any) => applyMerge(path, data)),
  });

  const mkSnap = (entries: Array<[string, any]>) => ({
    docs: entries.map(([p, data]) => ({
      id: p.split('/').pop() as string,
      data: () => data,
      ref: createDocRef(p),
    })),
    empty: entries.length === 0,
    size: entries.length,
  });

  // Direct children only — real collection queries never descend into
  // subcollections (an 'in_progress' item doc must not masquerade as a run).
  const childrenOf = (path: string) =>
    [...docs.entries()].filter(
      ([p]) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes('/'),
    );

  const createCollectionRef = (path: string) => ({
    doc: (id: string) => createDocRef(`${path}/${id}`),
    get: jest.fn().mockImplementation(async () => mkSnap(childrenOf(path))),
    where: (field: string, op: string, value: any) => {
      const filtered = () =>
        childrenOf(path).filter(
          ([, data]) =>
            op === 'in' ? value.includes(data[field]) : data[field] === value,
        );
      const query: any = {
        where: () => query,
        get: jest.fn().mockImplementation(async () => mkSnap(filtered())),
        limit: (n: number) => ({
          ...query,
          get: jest.fn().mockImplementation(async () => mkSnap(filtered().slice(0, n))),
        }),
      };
      return query;
    },
  });

  const batch = {
    set: jest.fn().mockImplementation((ref: any, data: any) => {
      docs.set(ref.path, { ...(docs.get(ref.path) ?? {}), ...data });
    }),
    update: jest.fn().mockImplementation((ref: any, data: any) => applyMerge(ref.path, data)),
    commit: jest.fn().mockResolvedValue(undefined),
  };

  return {
    collection: (id: string) => createCollectionRef(id),
    batch: jest.fn().mockReturnValue(batch),
  } as unknown as Firestore;
}

describe('CorpusMetadataService', () => {
  it('creates a run plan and writes pending item docs', async () => {
    const firestore = createFakeFirestore();
    const service = new CorpusMetadataService(firestore);

    const plan: CorpusRunPlan = {
      runId: 'test-run',
      symbols: ['QQQ', 'TQQQ'],
      startDate: '2026-01-01',
      endDate: '2026-01-10',
      totalItems: 2,
      items: [
        { symbol: 'QQQ', date: '2026-01-02' },
        { symbol: 'TQQQ', date: '2026-01-03' },
      ],
      dryRun: true,
      pilot: true,
    };

    await service.createRunPlan(plan);

    const runDoc = await service.getRunDoc('test-run');
    expect(runDoc).toBeDefined();
    expect(runDoc?.totalItems).toBe(2);
    // A dryRun plan is never dispatched — it is born 'completed' (Task #194).
    expect(runDoc?.status).toBe('completed');

    const qqq = await service.getItemDoc('test-run', 'QQQ_2026-01-02');
    expect(qqq?.status).toBe('pending');
    expect(qqq?.symbol).toBe('QQQ');
  });

  it('records a successful item and increments the run counter', async () => {
    const firestore = createFakeFirestore();
    const service = new CorpusMetadataService(firestore);

    await service.createRunPlan({
      runId: 'run-2',
      symbols: ['QQQ'],
      startDate: '2026-01-01',
      endDate: '2026-01-10',
      totalItems: 1,
      items: [{ symbol: 'QQQ', date: '2026-01-02' }],
      dryRun: false,
      pilot: false,
    });

    await service.setItemSuccess('run-2', 'QQQ_2026-01-02', {
      gcsPath: 'gs://bucket/historical-options/v1/QQQ/2026-01-02.json.gz',
      sha256: 'abc',
      bytes: 123,
      apiCalls: 1,
    });

    await service.incrementCompleted('run-2', 1);

    const item = await service.getItemDoc('run-2', 'QQQ_2026-01-02');
    expect(item?.status).toBe('success');
    expect(item?.sha256).toBe('abc');

    const run = await service.getRunDoc('run-2');
    expect(run?.completedItems).toBe(1);
    expect(run?.apiCalls).toBe(1);
  });

  it('flattens the chain bag onto the item doc (Task #227)', async () => {
    const firestore = createFakeFirestore();
    const service = new CorpusMetadataService(firestore);

    await service.setItemSuccess('run-4', 'QQQ_2026-01-02', {
      gcsPath: 'gs://bucket/historical-options/v1/QQQ/2026-01-02.json.gz',
      sha256: 'abc',
      bytes: 123,
      apiCalls: 1,
      chain: { putCount: 0, callCount: 5800, rowCount: 5800, flag: 'calls_only' },
      chainFlagConfirmed: true,
    });

    const item = await service.getItemDoc('run-4', 'QQQ_2026-01-02');
    expect(item).toMatchObject({
      putCount: 0,
      callCount: 5800,
      rowCount: 5800,
      chainFlag: 'calls_only',
      chainFlagConfirmed: true,
    });
  });

  it('omits chainFlag on the doc for a healthy (flagless) chain bag', async () => {
    const firestore = createFakeFirestore();
    const service = new CorpusMetadataService(firestore);

    await service.setItemSuccess('run-5', 'QQQ_2026-01-02', {
      gcsPath: 'gs://bucket/historical-options/v1/QQQ/2026-01-02.json.gz',
      sha256: 'abc',
      bytes: 123,
      apiCalls: 1,
      chain: { putCount: 10, callCount: 12, rowCount: 22 },
    });

    const item = await service.getItemDoc('run-5', 'QQQ_2026-01-02');
    expect(item).toMatchObject({ putCount: 10, callCount: 12, rowCount: 22 });
    expect(item?.chainFlag).toBeUndefined();
    expect(item?.chainFlagConfirmed).toBeUndefined();
  });

  it('records a failed item and increments the failed counter', async () => {
    const firestore = createFakeFirestore();
    const service = new CorpusMetadataService(firestore);

    await service.createRunPlan({
      runId: 'run-3',
      symbols: ['QQQ'],
      startDate: '2026-01-01',
      endDate: '2026-01-10',
      totalItems: 1,
      items: [{ symbol: 'QQQ', date: '2026-01-02' }],
      dryRun: false,
      pilot: false,
    });

    await service.setItemFailure('run-3', 'QQQ_2026-01-02', 'upstream error');
    await service.incrementFailed('run-3');

    const run = await service.getRunDoc('run-3');
    expect(run?.failedItems).toBe(1);
  });

  describe('finalizeRunIfDrained (Task #194)', () => {
    async function seedRun(
      service: CorpusMetadataService,
      statuses: CorpusItemStatus[],
      opts: { failedItems?: number; completedItems?: number; dryRun?: boolean } = {},
    ): Promise<void> {
      const runId = 'drain-run';
      await service.createRunPlan({
        runId,
        symbols: ['QQQ'],
        startDate: '2026-01-01',
        endDate: '2026-01-10',
        totalItems: statuses.length,
        items: statuses.map((_, i) => ({ symbol: 'QQQ', date: `2026-01-${i + 1}` })),
        dryRun: opts.dryRun ?? false,
        pilot: false,
      });
      for (let i = 0; i < statuses.length; i++) {
        await service.updateItem(runId, `QQQ_2026-01-${i + 1}`, { status: statuses[i] });
      }
      for (let i = 0; i < (opts.completedItems ?? 0); i++) {
        await service.incrementCompleted(runId, 0);
      }
      for (let i = 0; i < (opts.failedItems ?? 0); i++) {
        await service.incrementFailed(runId);
      }
    }

    it('returns undefined while a pending item remains', async () => {
      const service = new CorpusMetadataService(createFakeFirestore());
      await seedRun(service, ['success', 'pending'], { completedItems: 1 });
      expect(await service.finalizeRunIfDrained('drain-run')).toBeUndefined();
      expect((await service.getRunDoc('drain-run'))?.status).toBe('planned');
    });

    it('returns undefined while a failure-statused item awaits its enqueued retry', async () => {
      const service = new CorpusMetadataService(createFakeFirestore());
      await seedRun(service, ['success', 'failure'], { completedItems: 1 });
      expect(await service.finalizeRunIfDrained('drain-run')).toBeUndefined();
    });

    it('marks the run completed once every item is terminal', async () => {
      const service = new CorpusMetadataService(createFakeFirestore());
      await seedRun(service, ['success', 'skipped', 'permanent_failure'], {
        completedItems: 2,
        failedItems: 1,
      });
      await service.markRunStatus('drain-run', 'in_progress');
      expect(await service.finalizeRunIfDrained('drain-run')).toBe('completed');
      expect((await service.getRunDoc('drain-run'))?.status).toBe('completed');
    });

    it('marks the run failed when no item succeeded — verdict is statuses, not counters', async () => {
      const service = new CorpusMetadataService(createFakeFirestore());
      // A worker killed between setItemFailure and incrementFailed leaves
      // failedItems undercounted — the verdict must still be 'failed'.
      await seedRun(service, ['permanent_failure', 'permanent_failure'], { failedItems: 0 });
      await service.markRunStatus('drain-run', 'in_progress');
      expect(await service.finalizeRunIfDrained('drain-run')).toBe('failed');
      expect((await service.getRunDoc('drain-run'))?.status).toBe('failed');
    });

    it('treats a mixed success+failure drain as completed even when counters overcount', async () => {
      const service = new CorpusMetadataService(createFakeFirestore());
      // A duplicate task delivery can double-increment failedItems — the
      // verdict must come from item statuses, so the run stays 'completed'.
      await seedRun(service, ['success', 'permanent_failure'], {
        completedItems: 1,
        failedItems: 5,
      });
      await service.markRunStatus('drain-run', 'in_progress');
      expect(await service.finalizeRunIfDrained('drain-run')).toBe('completed');
      expect((await service.getRunDoc('drain-run'))?.status).toBe('completed');
    });

    it('finalizes a legacy non-terminal dryRun plan as completed — never failed', async () => {
      const service = new CorpusMetadataService(createFakeFirestore());
      // Prod zombies predate dryRun plans being born 'completed' — simulate
      // one by flipping the status back to 'planned' with dead items.
      await seedRun(service, ['permanent_failure', 'pending'], { dryRun: true });
      await service.markRunStatus('drain-run', 'planned');
      await service.updateItem('drain-run', 'QQQ_2026-01-2', { status: 'permanent_failure' });
      expect(await service.finalizeRunIfDrained('drain-run')).toBe('completed');
      expect((await service.getRunDoc('drain-run'))?.status).toBe('completed');
    });

    it('is idempotent on an already-terminal run', async () => {
      const service = new CorpusMetadataService(createFakeFirestore());
      await seedRun(service, ['success'], { completedItems: 1 });
      await service.markRunStatus('drain-run', 'completed');
      expect(await service.finalizeRunIfDrained('drain-run')).toBe('completed');
    });
  });

  describe('reconcileRunFinalization (Task #194 sweep backstop)', () => {
    const STALE_MS = 24 * 60 * 60 * 1000;

    async function staleRun(
      service: CorpusMetadataService,
      firestore: Firestore,
      runId: string,
      statuses: CorpusItemStatus[],
      ageMs: number,
      opts: {
        failedItems?: number;
        completedItems?: number;
        runStatus?: 'planned' | 'in_progress';
        freshAttemptedAtOnLast?: boolean;
      } = {},
    ): Promise<void> {
      await service.createRunPlan({
        runId,
        symbols: ['QQQ'],
        startDate: '2026-01-01',
        endDate: '2026-01-10',
        totalItems: statuses.length,
        items: statuses.map((_, i) => ({ symbol: 'QQQ', date: `2026-01-${i + 1}` })),
        dryRun: false,
        pilot: false,
      });
      for (let i = 0; i < statuses.length; i++) {
        const last = i === statuses.length - 1;
        // updateItem auto-stamps attemptedAt with a sentinel (no toMillis in
        // the fake → reads as old → reapable). Opt in to a real fresh
        // timestamp on the last item to simulate live mid-flight work.
        await service.updateItem(runId, `QQQ_2026-01-${i + 1}`, {
          status: statuses[i],
          ...(last && opts.freshAttemptedAtOnLast
            ? { attemptedAt: { toMillis: () => Date.now() } }
            : {}),
        } as any);
      }
      for (let i = 0; i < (opts.completedItems ?? 0); i++) {
        await service.incrementCompleted(runId, 0);
      }
      for (let i = 0; i < (opts.failedItems ?? 0); i++) {
        await service.incrementFailed(runId);
      }
      await service.markRunStatus(runId, opts.runStatus ?? 'in_progress');
      // No public API writes a past timestamp — go through the fake directly.
      await firestore
        .collection(OPTIONS_CORPUS_RUNS_COLLECTION)
        .doc(runId)
        .update({ updatedAt: { toMillis: () => Date.now() - ageMs } });
    }

    it('finalizes a drained in_progress run and counts it', async () => {
      const firestore = createFakeFirestore();
      const service = new CorpusMetadataService(firestore);
      await staleRun(service, firestore, 'run-a', ['success', 'skipped'], 60_000, { completedItems: 2 });
      const report = await service.reconcileRunFinalization({ staleMs: STALE_MS });
      expect(report).toMatchObject({ checked: 1, finalized: 1, reaped: 0, failed: [] });
      expect((await service.getRunDoc('run-a'))?.status).toBe('completed');
    });

    it('finalizes a drained planned run too', async () => {
      const firestore = createFakeFirestore();
      const service = new CorpusMetadataService(firestore);
      await staleRun(service, firestore, 'run-p', ['success'], 60_000, {
        completedItems: 1,
        runStatus: 'planned',
      });
      const report = await service.reconcileRunFinalization({ staleMs: STALE_MS });
      expect(report.finalized).toBe(1);
      expect((await service.getRunDoc('run-p'))?.status).toBe('completed');
    });

    it('leaves a fresh in_progress run with live items untouched', async () => {
      const firestore = createFakeFirestore();
      const service = new CorpusMetadataService(firestore);
      await staleRun(service, firestore, 'run-b', ['success', 'pending'], 60_000, { completedItems: 1 });
      const report = await service.reconcileRunFinalization({ staleMs: STALE_MS });
      expect(report).toMatchObject({ checked: 1, finalized: 0, reaped: 0 });
      expect((await service.getRunDoc('run-b'))?.status).toBe('in_progress');
      expect((await service.getItemDoc('run-b', 'QQQ_2026-01-2'))?.status).toBe('pending');
    });

    it('reaps dead items on a stale run then fails it when every item is dead', async () => {
      const firestore = createFakeFirestore();
      const service = new CorpusMetadataService(firestore);
      await staleRun(service, firestore, 'run-c', ['pending', 'in_progress', 'failure'], STALE_MS + 60_000, {});
      const report = await service.reconcileRunFinalization({ staleMs: STALE_MS });
      expect(report).toMatchObject({ finalized: 1, reaped: 3 });
      const run = await service.getRunDoc('run-c');
      expect(run?.status).toBe('failed');
      expect(run?.failedItems).toBe(3);
      expect((await service.getItemDoc('run-c', 'QQQ_2026-01-1'))?.status).toBe('permanent_failure');
      expect((await service.getItemDoc('run-c', 'QQQ_2026-01-1'))?.error).toBe('run-abandoned');
    });

    it('completes a stale run with mixed settled + dead items', async () => {
      const firestore = createFakeFirestore();
      const service = new CorpusMetadataService(firestore);
      await staleRun(service, firestore, 'run-d', ['success', 'pending'], STALE_MS + 60_000, {
        completedItems: 1,
      });
      const report = await service.reconcileRunFinalization({ staleMs: STALE_MS });
      expect(report).toMatchObject({ finalized: 1, reaped: 1 });
      const run = await service.getRunDoc('run-d');
      expect(run?.status).toBe('completed');
      expect(run?.failedItems).toBe(1);
      expect((await service.getItemDoc('run-d', 'QQQ_2026-01-2'))?.status).toBe('permanent_failure');
    });

    it('reaps more than one batch in a single pass — stale runs do not reset their own clock', async () => {
      const firestore = createFakeFirestore();
      const service = new CorpusMetadataService(firestore);
      await staleRun(service, firestore, 'run-big', Array(600).fill('pending'), STALE_MS + 60_000, {});
      const report = await service.reconcileRunFinalization({ staleMs: STALE_MS });
      expect(report).toMatchObject({ finalized: 1, reaped: 600 });
      const run = await service.getRunDoc('run-big');
      expect(run?.status).toBe('failed');
      expect((run as any)?.lastReapedAt).toBeDefined();
    });

    it('honours the per-run reap budget and stays stale for the next pass', async () => {
      const firestore = createFakeFirestore();
      const service = new CorpusMetadataService(firestore);
      await staleRun(service, firestore, 'run-cap', Array(600).fill('pending'), STALE_MS + 60_000, {});
      const report = await service.reconcileRunFinalization({ staleMs: STALE_MS, maxReapPerRun: 200 });
      expect(report).toMatchObject({ finalized: 0, reaped: 200 });
      const run = await service.getRunDoc('run-cap');
      expect(run?.status).toBe('in_progress');
      // Reaping must not bump updatedAt — the run stays stale so the next
      // pass continues reaping immediately instead of skipping a cycle.
      expect(run?.updatedAt.toMillis()).toBeLessThan(Date.now() - STALE_MS);
      const remaining = await service.listItems('run-cap');
      expect(remaining.filter((i) => i.data.status === 'pending')).toHaveLength(400);
    });

    it('does not reap an item with a fresh attemptedAt — live work on a stale run', async () => {
      const firestore = createFakeFirestore();
      const service = new CorpusMetadataService(firestore);
      await staleRun(service, firestore, 'run-live', ['pending', 'in_progress'], STALE_MS + 60_000, {
        freshAttemptedAtOnLast: true,
      });
      const report = await service.reconcileRunFinalization({ staleMs: STALE_MS });
      expect(report.reaped).toBe(1);
      expect((await service.getItemDoc('run-live', 'QQQ_2026-01-2'))?.status).toBe('in_progress');
      expect((await service.getItemDoc('run-live', 'QQQ_2026-01-1'))?.status).toBe('permanent_failure');
    });

    it('isolates a poison run — the rest of the scan still finalizes', async () => {
      const firestore = createFakeFirestore();
      const service = new CorpusMetadataService(firestore);
      await staleRun(service, firestore, 'run-bad', ['success'], 60_000, { completedItems: 1 });
      await staleRun(service, firestore, 'run-ok', ['success'], 60_000, { completedItems: 1 });
      jest
        .spyOn(service, 'markRunStatus')
        .mockImplementation(async (runId, status) => {
          if (runId === 'run-bad') throw new Error('firestore write failed');
          return CorpusMetadataService.prototype.markRunStatus.call(service, runId, status);
        });
      const report = await service.reconcileRunFinalization({ staleMs: STALE_MS });
      expect(report.finalized).toBe(1);
      expect(report.failed).toEqual([{ runId: 'run-bad', error: 'firestore write failed' }]);
      expect((await service.getRunDoc('run-bad'))?.status).toBe('in_progress');
      expect((await service.getRunDoc('run-ok'))?.status).toBe('completed');
    });

    it('does not scan terminal runs', async () => {
      const firestore = createFakeFirestore();
      const service = new CorpusMetadataService(firestore);
      await staleRun(service, firestore, 'run-e', ['success'], STALE_MS + 60_000, { completedItems: 1 });
      await service.markRunStatus('run-e', 'completed');
      const report = await service.reconcileRunFinalization({ staleMs: STALE_MS });
      expect(report.checked).toBe(0);
      expect(report.finalized).toBe(0);
    });
  });
});
