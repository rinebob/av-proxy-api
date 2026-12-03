/**
 * Spec for onSymbolAddedCore — the decision logic behind the onSymbolAdded
 * Firestore trigger (Task #298, Thread #275).
 *
 * Contract pins:
 * - Hydrated docs (`type` present) must behave byte-for-byte like the legacy
 *   trigger — `resolveOnboarding` is never invoked.
 * - Unhydrated docs (minimal endpoint docs with no `type`) run
 *   search → merge avFields → backfill; every reject class writes
 *   `onboarding_failed` + `_isActive:false` and publishes `status:'failed'`.
 * - The legacy `pending` dead-end is gone: any D/W/M interval failure now
 *   writes `onboarding_failed` and publishes `BACKFILL_FAILED` instead of
 *   stranding the symbol.
 * - `source` passes through on every publish; when absent the key is omitted.
 * - The overview-retry enqueue carries `docCreatedAtMs` from `_createdAt`
 *   so the task can detect a superseded (delete+recreate) doc.
 */
import {
  AlphaVantageEndpoint,
  TRACKED_SYMBOL_V2_FIELDS as F,
  TrackedSymbolOnboardingStatus,
} from '@shared/alpha-vantage';

import {
  onSymbolAddedCore,
  type EnsureIntervalOptions,
  type OnSymbolAddedDeps,
  type OnSymbolAddedDoc,
} from '../../../src/v2/alpha-vantage/triggers/on-symbol-added.core';
import type { OnboardingResolution } from '../../../src/v2/alpha-vantage/services/symbol-onboarding.service';
import {
  AVAILABLE_INTERVALS,
  type SymbolAddedPayloadV1,
} from '../../../src/v2/partner/schemas/symbol-added.schema';

// ---------- fakes ----------

interface Calls {
  intervals: { symbol: string; endpoint: AlphaVantageEndpoint; opts: EnsureIntervalOptions }[];
  overview: string[];
  resolves: string[];
  enqueues: { symbol: string; attempt: number; docCreatedAtMs: number }[];
  publishes: { payload: SymbolAddedPayloadV1; opts: { symbol: string } }[];
  sets: Record<string, unknown>[];
  symbolDataDocs: string[];
  errors: string[];
}

interface FakeOpts {
  intervalResults?: Partial<Record<AlphaVantageEndpoint, boolean>>;
  overviewOk?: boolean;
  resolution?: OnboardingResolution;
  enqueueThrows?: boolean;
  publishThrows?: boolean;
}

function makeDeps(opts: FakeOpts = {}): { deps: OnSymbolAddedDeps; calls: Calls } {
  const calls: Calls = {
    intervals: [], overview: [], resolves: [], enqueues: [], publishes: [], sets: [], symbolDataDocs: [], errors: [],
  };
  const deps: OnSymbolAddedDeps = {
    ensureInterval: async (symbol, endpoint, o) => {
      calls.intervals.push({ symbol, endpoint, opts: o });
      return opts.intervalResults?.[endpoint] ?? true;
    },
    ensureOverview: async (symbol) => { calls.overview.push(symbol); return opts.overviewOk ?? true; },
    resolveOnboarding: async (symbol) => {
      calls.resolves.push(symbol);
      return opts.resolution ?? { ok: false, reason: 'SYMBOL_NOT_FOUND' };
    },
    enqueueOverviewRetry: async (p) => {
      calls.enqueues.push(p);
      if (opts.enqueueThrows) throw new Error('enqueue boom');
    },
    publish: async (payload, o) => {
      if (opts.publishThrows) { calls.errors.push('publish-throw'); throw new Error('publish boom'); }
      calls.publishes.push({ payload, opts: o });
    },
    setTrackedDoc: async (fields) => { calls.sets.push(fields); },
    ensureSymbolDataDoc: async (symbol) => { calls.symbolDataDocs.push(symbol); },
    logger: {
      log: () => {}, info: () => {}, warn: () => {},
      error: (m: string) => { calls.errors.push(m); },
    },
  };
  return { deps, calls };
}

// ---------- fixtures ----------

const CREATED_MS = 1_700_000_000_000;

const hydratedEquity = (): OnSymbolAddedDoc => ({
  [F.SYMBOL]: 'NVDA',
  [F.TYPE]: 'Equity',
  [F.REGION]: 'United States',
  [F.CREATED_AT]: { toMillis: () => CREATED_MS },
});

const hydratedEtf = (): OnSymbolAddedDoc => ({ ...hydratedEquity(), [F.TYPE]: 'ETF' });

/** Minimal doc shape written by partnerAddTrackedSymbolV2 — no AV fields. */
const unhydrated = (): OnSymbolAddedDoc => ({
  [F.SYMBOL]: 'NVDA',
  [F.IS_ACTIVE]: true,
  [F.CREATED_AT]: { toMillis: () => CREATED_MS },
  [F.LAST_UPDATED]: { toMillis: () => CREATED_MS },
});

const equityResolution: OnboardingResolution = {
  ok: true,
  avFields: {
    symbol: 'NVDA', name: 'NVIDIA Corp', type: 'Equity', region: 'United States',
    marketOpen: '09:30', marketClose: '16:00', timezone: 'UTC-04', currency: 'USD', matchScore: '1.0000',
  },
};

const firstPublish = (calls: Calls) => calls.publishes[0]?.payload;
const lastSet = (calls: Calls) => calls.sets[calls.sets.length - 1];

// ---------- hydrated regression ----------

describe('onSymbolAddedCore — hydrated doc (legacy path)', () => {
  it('never invokes resolveOnboarding on a hydrated doc', async () => {
    const { deps, calls } = makeDeps();
    await onSymbolAddedCore('NVDA', hydratedEquity(), deps);
    expect(calls.resolves).toEqual([]);
  });

  it('equity: D/W/M + overview ok → READY + ready publish (companyInfoAvailable:true)', async () => {
    const { deps, calls } = makeDeps();
    await onSymbolAddedCore('NVDA', hydratedEquity(), deps);

    const endpoints = calls.intervals.map((i) => i.endpoint);
    expect(endpoints).toEqual([
      AlphaVantageEndpoint.TIME_SERIES_DAILY_ADJUSTED,
      AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED,
      AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED,
    ]);
    expect(calls.overview).toEqual(['NVDA']);
    expect(calls.symbolDataDocs).toEqual(['NVDA']);

    expect(lastSet(calls)).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.READY,
    });
    expect(lastSet(calls)[F.READY_AT]).toBeDefined();

    const p = firstPublish(calls);
    expect(p).toMatchObject({
      version: 'v1', symbols: ['NVDA'], status: 'ready',
      availableIntervals: AVAILABLE_INTERVALS, companyInfoAvailable: true,
    });
    expect(p).not.toHaveProperty('source');
  });

  it('non-equity: skips overview, READY + ready publish (companyInfoAvailable:false)', async () => {
    const { deps, calls } = makeDeps();
    await onSymbolAddedCore('SPY', hydratedEtf(), deps);

    expect(calls.overview).toEqual([]);
    expect(lastSet(calls)).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.READY,
    });
    const p = firstPublish(calls);
    expect(p).toMatchObject({ status: 'ready', companyInfoAvailable: false });
    expect(p).not.toHaveProperty('source');
  });

  it('equity + overview fail → PRICE_DATA_READY + enqueue {attempt:1, docCreatedAtMs}, no publish', async () => {
    const { deps, calls } = makeDeps({ overviewOk: false });
    await onSymbolAddedCore('NVDA', hydratedEquity(), deps);

    expect(lastSet(calls)).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.PRICE_DATA_READY,
    });
    expect(calls.enqueues).toEqual([{ symbol: 'NVDA', attempt: 1, docCreatedAtMs: CREATED_MS }]);
    expect(calls.publishes).toEqual([]);
  });

  it('enqueue failure → onboarding_failed + BACKFILL_FAILED publish (price_data_ready cannot strand)', async () => {
    const { deps, calls } = makeDeps({ overviewOk: false, enqueueThrows: true });
    await expect(onSymbolAddedCore('NVDA', hydratedEquity(), deps)).resolves.toBeUndefined();

    // PRICE_DATA_READY is written first (the intent), then the enqueue
    // failure demotes it to a terminal onboarding_failed.
    expect(calls.sets[0]).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.PRICE_DATA_READY,
    });
    expect(lastSet(calls)).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.ONBOARDING_FAILED,
      [F.IS_ACTIVE]: false,
    });
    expect(String(lastSet(calls)[F.ONBOARDING_FAILURE_REASON])).toContain('BACKFILL_FAILED:overview-enqueue');

    const p = firstPublish(calls);
    expect(p).toMatchObject({ status: 'failed', failureReason: 'BACKFILL_FAILED', availableIntervals: [] });
  });

  it('absent _createdAt → enqueue carries docCreatedAtMs 0 (unknown epoch)', async () => {
    const { deps, calls } = makeDeps({ overviewOk: false });
    const doc = hydratedEquity();
    delete doc[F.CREATED_AT];
    await onSymbolAddedCore('NVDA', doc, deps);
    expect(calls.enqueues).toEqual([{ symbol: 'NVDA', attempt: 1, docCreatedAtMs: 0 }]);
  });

  it('publish failure is swallowed (doc write already committed)', async () => {
    const { deps, calls } = makeDeps({ publishThrows: true });
    await expect(onSymbolAddedCore('NVDA', hydratedEquity(), deps)).resolves.toBeUndefined();
    expect(lastSet(calls)).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.READY,
    });
  });

  it('passes _source through on the ready publish when present', async () => {
    const { deps, calls } = makeDeps();
    const doc = { ...hydratedEtf(), [F.SOURCE]: 'partner-x' };
    await onSymbolAddedCore('SPY', doc, deps);
    expect(firstPublish(calls)).toMatchObject({ status: 'ready', source: 'partner-x' });
  });
});

// ---------- pending dead-end fix ----------

describe('onSymbolAddedCore — D/W/M failure → onboarding_failed (pending fix)', () => {
  it.each([
    ['daily only', { [AlphaVantageEndpoint.TIME_SERIES_DAILY_ADJUSTED]: false }, 'daily'],
    ['weekly only', { [AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED]: false }, 'weekly'],
    ['monthly only', { [AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED]: false }, 'monthly'],
    [
      'all three',
      {
        [AlphaVantageEndpoint.TIME_SERIES_DAILY_ADJUSTED]: false,
        [AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED]: false,
        [AlphaVantageEndpoint.TIME_SERIES_MONTHLY_ADJUSTED]: false,
      },
      'daily,weekly,monthly',
    ],
  ])('%s failure → onboarding_failed + BACKFILL_FAILED publish naming %s', async (_l, intervalResults, detail) => {
    const { deps, calls } = makeDeps({ intervalResults });
    await onSymbolAddedCore('NVDA', hydratedEquity(), deps);

    expect(lastSet(calls)).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.ONBOARDING_FAILED,
      [F.IS_ACTIVE]: false,
      [F.ONBOARDING_FAILURE_REASON]: `BACKFILL_FAILED:${detail}`,
    });
    expect(lastSet(calls)[F.ONBOARDING_FAILED_AT]).toBeDefined();
    expect(lastSet(calls)[F.LAST_UPDATED]).toBeDefined();

    const p = firstPublish(calls);
    expect(p).toMatchObject({
      status: 'failed', failureReason: 'BACKFILL_FAILED', availableIntervals: [],
    });
    expect(p).not.toHaveProperty('source');
    // The search seam stays cold on the hydrated failure path too.
    expect(calls.resolves).toEqual([]);
    // No symbol-data doc and no enqueue on the failed path.
    expect(calls.symbolDataDocs).toEqual([]);
    expect(calls.enqueues).toEqual([]);
  });

  it('failed publish carries _source when present', async () => {
    const { deps, calls } = makeDeps({
      intervalResults: { [AlphaVantageEndpoint.TIME_SERIES_WEEKLY_ADJUSTED]: false },
    });
    const doc = { ...hydratedEquity(), [F.SOURCE]: 'partner-x' };
    await onSymbolAddedCore('NVDA', doc, deps);
    expect(firstPublish(calls)).toMatchObject({ status: 'failed', source: 'partner-x' });
  });
});

// ---------- search-if-unhydrated ----------

describe('onSymbolAddedCore — unhydrated doc → resolveSymbolOnboarding', () => {
  it('resolution success: merges avFields, then onboards with hydrated type (equity → overview)', async () => {
    const { deps, calls } = makeDeps({ resolution: equityResolution });
    await onSymbolAddedCore('NVDA', unhydrated(), deps);

    expect(calls.resolves).toEqual(['NVDA']);
    // avFields merged onto the doc before the interval fetches resolve state.
    expect(calls.sets[0]).toMatchObject(equityResolution.avFields);
    // Equity → overview fetched; all ok → READY + ready publish.
    expect(calls.overview).toEqual(['NVDA']);
    expect(lastSet(calls)).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.READY,
    });
    expect(firstPublish(calls)).toMatchObject({ status: 'ready', companyInfoAvailable: true });
  });

  it.each([
    ['SYMBOL_NOT_FOUND', { ok: false, reason: 'SYMBOL_NOT_FOUND' } as OnboardingResolution],
    ['UNSUPPORTED_TYPE', { ok: false, reason: 'UNSUPPORTED_TYPE', detail: 'Mutual Fund' } as OnboardingResolution],
    ['AMBIGUOUS_MATCH', { ok: false, reason: 'AMBIGUOUS_MATCH', detail: '3' } as OnboardingResolution],
  ])('resolution %s → onboarding_failed doc + failed publish, no backfill', async (reason, resolution) => {
    const { deps, calls } = makeDeps({ resolution });
    await onSymbolAddedCore('ZZZZ', unhydrated(), deps);

    expect(calls.sets).toHaveLength(1);
    const w = calls.sets[0];
    expect(w).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.ONBOARDING_FAILED,
      [F.IS_ACTIVE]: false,
    });
    expect(w[F.ONBOARDING_FAILED_AT]).toBeDefined();
    expect(w[F.LAST_UPDATED]).toBeDefined();
    expect(String(w[F.ONBOARDING_FAILURE_REASON])).toContain(reason);

    const p = firstPublish(calls);
    expect(p).toMatchObject({ status: 'failed', failureReason: reason, availableIntervals: [] });
    expect(p).not.toHaveProperty('source');

    // No AV backfill work happens after a failed resolution.
    expect(calls.intervals).toEqual([]);
    expect(calls.overview).toEqual([]);
    expect(calls.enqueues).toEqual([]);
    expect(calls.symbolDataDocs).toEqual([]);
  });

  it('UNSUPPORTED_TYPE detail lands in _onboardingFailureReason for ops forensics', async () => {
    const { deps, calls } = makeDeps({
      resolution: { ok: false, reason: 'UNSUPPORTED_TYPE', detail: 'Mutual Fund' },
    });
    await onSymbolAddedCore('MF1', unhydrated(), deps);
    expect(String(calls.sets[0][F.ONBOARDING_FAILURE_REASON])).toBe('UNSUPPORTED_TYPE:Mutual Fund');
  });

  it('failed resolution publish carries _source when present', async () => {
    const { deps, calls } = makeDeps({ resolution: { ok: false, reason: 'SYMBOL_NOT_FOUND' } });
    const doc = { ...unhydrated(), [F.SOURCE]: 'partner-x' };
    await onSymbolAddedCore('ZZZZ', doc, deps);
    expect(firstPublish(calls)).toMatchObject({ status: 'failed', source: 'partner-x' });
  });

  it('unhydrated + overview failure → enqueue carries docCreatedAtMs from _createdAt', async () => {
    const { deps, calls } = makeDeps({ resolution: equityResolution, overviewOk: false });
    await onSymbolAddedCore('NVDA', unhydrated(), deps);
    expect(calls.enqueues).toEqual([{ symbol: 'NVDA', attempt: 1, docCreatedAtMs: CREATED_MS }]);
  });

  it('resolveOnboarding THROWS (transport error) → terminal onboarding_failed + failed publish, no strand', async () => {
    const { deps, calls } = makeDeps({ resolution: { ok: false, reason: 'SYMBOL_NOT_FOUND' } });
    deps.resolveOnboarding = async () => { throw new Error('AV timeout'); };
    await onSymbolAddedCore('ZZZZ', unhydrated(), deps);

    expect(lastSet(calls)).toMatchObject({
      [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.ONBOARDING_FAILED,
      [F.IS_ACTIVE]: false,
    });
    expect(String(lastSet(calls)[F.ONBOARDING_FAILURE_REASON])).toBe('BACKFILL_FAILED:symbol-search: AV timeout');
    expect(firstPublish(calls)).toMatchObject({ status: 'failed', failureReason: 'BACKFILL_FAILED' });
    expect(calls.intervals).toEqual([]);
  });

  it.each([null, '', 42])('doc with type=%j counts as unhydrated → search invoked', async (type) => {
    const { deps, calls } = makeDeps({ resolution: { ok: false, reason: 'SYMBOL_NOT_FOUND' } });
    const doc = { ...unhydrated(), [F.TYPE]: type };
    await onSymbolAddedCore('ZZZZ', doc, deps);
    expect(calls.resolves).toEqual(['ZZZZ']);
  });

  it.each(['', '   '])('_source=%j → source key omitted from payloads', async (badSource) => {
    const { deps, calls } = makeDeps({ resolution: { ok: false, reason: 'SYMBOL_NOT_FOUND' } });
    const doc = { ...unhydrated(), [F.SOURCE]: badSource };
    await onSymbolAddedCore('ZZZZ', doc, deps);
    expect(firstPublish(calls)).not.toHaveProperty('source');
  });
});
