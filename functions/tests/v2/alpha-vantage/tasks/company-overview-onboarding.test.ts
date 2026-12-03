/**
 * Spec for companyOverviewOnboardingCore — the decision logic behind the
 * processCompanyOverviewOnboardingTask Cloud Task (Task #299, Thread #275).
 *
 * Contract pins:
 * - Success → READY doc write + `ready` publish with `companyInfoAvailable:true`
 *   and `source` carried from the doc's `_source`.
 * - Max attempts → keep the `onboarding_failed` doc write (ops record) AND
 *   publish `ready` + `companyInfoAvailable:false` (+`source`) — the symbol is
 *   usable (D/W/M done); `_isActive` is never touched.
 * - Superseded-doc guard → payload `docCreatedAtMs` vs doc `_createdAt`
 *   millis: mismatch → drop (zero writes, zero publish, zero fetch).
 *   `0`/absent either side = epoch unverifiable → NOT superseded (run).
 * - Re-enqueue preserves `docCreatedAtMs` across attempts.
 */
import {
  TRACKED_SYMBOL_V2_FIELDS as F,
  TrackedSymbolOnboardingStatus,
} from '@shared/alpha-vantage';

import {
  companyOverviewOnboardingCore,
  type CompanyOverviewOnboardingDeps,
  type CompanyOverviewOnboardingPayload,
} from '../../../../src/v2/alpha-vantage/tasks/company-overview-onboarding.core';
import type { SymbolAddedPayloadV1 } from '../../../../src/v2/partner/schemas/symbol-added.schema';

// ---------- fakes ----------

const CREATED_MS = 1_700_000_000_000;

interface Calls {
  fetches: string[];
  sets: Record<string, unknown>[];
  publishes: { payload: SymbolAddedPayloadV1; opts: { symbol: string } }[];
  enqueues: { symbol: string; attempt: number; docCreatedAtMs: number }[];
  errors: string[];
}

interface FakeOpts {
  docData?: Record<string, unknown>;
  docExists?: boolean;
  overviewOk?: boolean;
  fetchThrows?: boolean;
  enqueueThrows?: boolean;
  publishThrows?: boolean;
}

function trackedDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [F.SYMBOL]: 'NVDA',
    [F.TYPE]: 'Equity',
    [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.PRICE_DATA_READY,
    [F.CREATED_AT]: { toMillis: () => CREATED_MS },
    [F.IS_ACTIVE]: true,
    ...overrides,
  };
}

function makeDeps(opts: FakeOpts = {}): { deps: CompanyOverviewOnboardingDeps; calls: Calls } {
  const calls: Calls = { fetches: [], sets: [], publishes: [], enqueues: [], errors: [] };
  const deps: CompanyOverviewOnboardingDeps = {
    fetchOverview: async (symbol) => {
      calls.fetches.push(symbol);
      if (opts.fetchThrows) throw new Error('AV boom');
      return opts.overviewOk ?? true;
    },
    getTrackedDoc: async () => ({
      exists: opts.docExists ?? true,
      id: 'NVDA',
      // Mirror Firestore: data() on a nonexistent doc returns undefined.
      data: () => ((opts.docExists ?? true) ? (opts.docData ?? trackedDoc()) : undefined),
    }),
    setTrackedDoc: async (fields) => { calls.sets.push(fields); },
    publish: async (payload, o) => {
      if (opts.publishThrows) throw new Error('pubsub boom');
      calls.publishes.push({ payload, opts: o });
    },
    enqueue: async (p) => {
      calls.enqueues.push(p);
      if (opts.enqueueThrows) throw new Error('enqueue boom');
    },
    logger: { info: () => {}, warn: () => {}, error: (m: string) => { calls.errors.push(m); } },
  };
  return { deps, calls };
}

const run = (deps: CompanyOverviewOnboardingDeps, payload: Partial<CompanyOverviewOnboardingPayload> = {}) =>
  companyOverviewOnboardingCore(
    { symbol: 'NVDA', attempt: 1, docCreatedAtMs: CREATED_MS, ...payload },
    deps,
  );

const firstPublish = (calls: Calls) => calls.publishes[0]?.payload;
const lastSet = (calls: Calls) => calls.sets[calls.sets.length - 1];

// ---------- success path ----------

describe('companyOverviewOnboardingCore — success', () => {
  it('overview ok → READY + ready publish (companyInfoAvailable:true) with _source', async () => {
    const { deps, calls } = makeDeps({ docData: trackedDoc({ [F.SOURCE]: 'partner-x' }) });
    await run(deps);

    expect(calls.fetches).toEqual(['NVDA']);
    expect(lastSet(calls)).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.READY,
    });
    expect(lastSet(calls)[F.READY_AT]).toBeDefined();

    const p = firstPublish(calls);
    expect(p).toMatchObject({
      version: 'v1', symbols: ['NVDA'], status: 'ready',
      availableIntervals: expect.any(Array), companyInfoAvailable: true, source: 'partner-x',
    });
    expect(calls.publishes[0].opts).toEqual({ symbol: 'NVDA' });
    expect(calls.enqueues).toEqual([]);
  });

  it('no _source on doc → source key omitted entirely', async () => {
    const { deps, calls } = makeDeps();
    await run(deps);
    expect(firstPublish(calls)).not.toHaveProperty('source');
  });
});

// ---------- idempotency / guards ----------

describe('companyOverviewOnboardingCore — guards', () => {
  it('doc already READY → early return, no fetch/write/publish', async () => {
    const { deps, calls } = makeDeps({
      docData: trackedDoc({ [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.READY }),
    });
    await run(deps);
    expect(calls.fetches).toEqual([]);
    expect(calls.sets).toEqual([]);
    expect(calls.publishes).toEqual([]);
    expect(calls.enqueues).toEqual([]);
  });

  it('docCreatedAtMs mismatch (recreated doc) → drop: zero fetch/write/publish/enqueue', async () => {
    const { deps, calls } = makeDeps();
    await run(deps, { docCreatedAtMs: CREATED_MS + 999 });
    expect(calls.fetches).toEqual([]);
    expect(calls.sets).toEqual([]);
    expect(calls.publishes).toEqual([]);
    expect(calls.enqueues).toEqual([]);
  });

  it.each([0, undefined])('docCreatedAtMs=%s (epoch unknown) → unverifiable → task runs', async (ms) => {
    const { deps, calls } = makeDeps();
    await run(deps, { docCreatedAtMs: ms });
    expect(calls.fetches).toEqual(['NVDA']);
  });

  it('payload ms present but doc lacks _createdAt → unverifiable → task runs', async () => {
    const doc = trackedDoc();
    delete doc[F.CREATED_AT];
    const { deps, calls } = makeDeps({ docData: doc });
    await run(deps);
    expect(calls.fetches).toEqual(['NVDA']);
  });
});

// ---------- retry / max-attempts ----------

describe('companyOverviewOnboardingCore — retry + max-attempts', () => {
  it('failure below max → re-enqueue preserves docCreatedAtMs', async () => {
    const { deps, calls } = makeDeps({ overviewOk: false });
    await run(deps, { attempt: 3 });

    expect(calls.sets).toEqual([]); // no doc write on a retryable failure
    expect(calls.publishes).toEqual([]);
    expect(calls.enqueues).toEqual([{ symbol: 'NVDA', attempt: 4, docCreatedAtMs: CREATED_MS }]);
  });

  it('empty overview response counts as failure → re-enqueue', async () => {
    const { deps, calls } = makeDeps({ overviewOk: false });
    await run(deps);
    expect(calls.enqueues).toEqual([{ symbol: 'NVDA', attempt: 2, docCreatedAtMs: CREATED_MS }]);
  });

  it('re-enqueue failure propagates (Cloud Tasks retries the dispatch)', async () => {
    const { deps } = makeDeps({ overviewOk: false, enqueueThrows: true });
    await expect(run(deps)).rejects.toThrow('enqueue boom');
  });

  it('attempt >= 5 → onboarding_failed doc write AND ready/companyInfoAvailable:false publish (+source)', async () => {
    const { deps, calls } = makeDeps({
      overviewOk: false,
      docData: trackedDoc({ [F.SOURCE]: 'partner-x' }),
    });
    await run(deps, { attempt: 5 });

    expect(lastSet(calls)).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.ONBOARDING_FAILED,
    });
    expect(lastSet(calls)[F.ONBOARDING_FAILED_AT]).toBeDefined();
    expect(lastSet(calls)[F.ONBOARDING_FAILURE_REASON]).toBeDefined();
    // _isActive untouched — symbol remains usable.
    expect(lastSet(calls)).not.toHaveProperty(F.IS_ACTIVE);

    const p = firstPublish(calls);
    expect(p).toMatchObject({
      status: 'ready', companyInfoAvailable: false, source: 'partner-x',
      availableIntervals: expect.any(Array),
    });
    expect(calls.enqueues).toEqual([]);
  });

  it('fetch throw → real error message lands in _onboardingFailureReason at max attempts', async () => {
    const { deps, calls } = makeDeps({ fetchThrows: true });
    await run(deps, { attempt: 5 });
    expect(lastSet(calls)[F.ONBOARDING_FAILURE_REASON]).toBe('OVERVIEW_FAILED:AV boom');
  });

  it('attempt >= 5 failure → publish still fires without _source', async () => {
    const { deps, calls } = makeDeps({ overviewOk: false });
    await run(deps, { attempt: 5 });
    const p = firstPublish(calls);
    expect(p).toMatchObject({ status: 'ready', companyInfoAvailable: false });
    expect(p).not.toHaveProperty('source');
  });

  it('doc deleted (exists:false, delete+recreate gap) → drop, zero writes, no zombie doc', async () => {
    const { deps, calls } = makeDeps({ docExists: false });
    await run(deps);
    expect(calls.fetches).toEqual([]);
    expect(calls.sets).toEqual([]);
    expect(calls.publishes).toEqual([]);
    expect(calls.enqueues).toEqual([]);
  });

  it('publish throw on success → swallowed (doc stays READY, no pointless re-enqueue)', async () => {
    const { deps, calls } = makeDeps({ publishThrows: true });
    await run(deps);
    expect(lastSet(calls)[F.ONBOARDING_STATUS]).toBe(TrackedSymbolOnboardingStatus.READY);
    expect(calls.enqueues).toEqual([]);
  });

  it('publish throw at max attempts → swallowed, does not rethrow', async () => {
    const { deps, calls } = makeDeps({ overviewOk: false, publishThrows: true });
    await expect(run(deps, { attempt: 5 })).resolves.toBeUndefined();
    expect(lastSet(calls)[F.ONBOARDING_STATUS]).toBe(TrackedSymbolOnboardingStatus.ONBOARDING_FAILED);
  });
});
