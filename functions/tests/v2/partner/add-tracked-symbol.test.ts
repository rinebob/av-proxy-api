/**
 * Spec for addTrackedSymbolCore — the doc-state matrix + request validation
 * for the partnerAddTrackedSymbolV2 endpoint (Task #297, Thread #275).
 *
 * Matrix ordering pin: `_onboardingStatus` is checked BEFORE `_isActive` —
 * an `onboarding_failed` doc is also inactive and must take the recreate
 * path, never REACTIVATED.
 *
 * The whole matrix runs in one transaction (atomicity pin): a bare
 * get→set could resurrect a skeletal doc after a racing delete+create and
 * answer ALREADY_TRACKED forever without ever onboarding.
 */
import { TRACKED_SYMBOL_V2_FIELDS as F, TrackedSymbolOnboardingStatus } from '@shared/alpha-vantage';
import { FirestoreCollection } from '@shared/firestore';

import { addTrackedSymbolCore, type AddTrackedSymbolDeps } from '../../../src/v2/partner/add-tracked-symbol.core';

class FakeDb {
  docState: { exists: boolean; data: any };
  ops: string[] = [];
  creates: any[] = [];
  sets: { data: any; opts: any }[] = [];
  createConflictCode: number | null = null; // simulate commit-time create-on-existing (6 or 9)

  constructor(snap: { exists: boolean; data: any }) {
    this.docState = { exists: snap.exists, data: snap.data };
  }

  readonly ref = {
    get: async () => ({ exists: this.docState.exists, id: 'X', data: () => this.docState.data }),
    set: async (d: any, o: any) => { this.ops.push('set'); this.sets.push({ data: d, opts: o }); },
    delete: async () => { this.ops.push('delete'); this.docState.exists = false; },
    create: async (d: any) => { this.ops.push('create'); this.creates.push(d); },
  };

  readonly db = {
    collection: (_p: string) => ({ doc: () => this.ref }) as any,
    runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> =>
      fn({
        get: async () => ({ exists: this.docState.exists, id: 'X', data: () => this.docState.data }),
        create: (_r: any, d: any) => {
          this.ops.push('create');
          this.creates.push(d);
          if (this.createConflictCode !== null || this.docState.exists) {
            throw Object.assign(new Error('create conflict'), { code: this.createConflictCode ?? 9 });
          }
          this.docState = { exists: true, data: d };
        },
        set: (_r: any, d: any, o: any) => {
          this.ops.push('set');
          this.sets.push({ data: d, opts: o });
          this.docState = { exists: true, data: { ...this.docState.data, ...d } };
        },
        delete: (_r: any) => {
          this.ops.push('delete');
          this.docState = { exists: false, data: undefined };
        },
      }),
  };
}

function depsWith(fake: FakeDb): { deps: AddTrackedSymbolDeps; collectionPath: string[] } {
  const collectionPath: string[] = [];
  return {
    collectionPath,
    deps: {
      db: {
        collection: (p: string) => { collectionPath.push(p); return fake.db.collection(p); },
        runTransaction: fake.db.runTransaction,
      } as AddTrackedSymbolDeps['db'],
      logger: { info: () => {}, warn: () => {} },
    },
  };
}

const run = (deps: AddTrackedSymbolDeps, req: any) =>
  addTrackedSymbolCore(req, deps);

describe('addTrackedSymbolCore — request validation', () => {
  const ref = () => depsWith(new FakeDb({ exists: false, data: undefined })).deps;

  it.each([
    [{}, 'missing'],
    [{ symbol: '' }, 'empty'],
    [{ symbol: '   ' }, 'whitespace-only'],
    [{ symbol: 123 }, 'non-string'],
    [{ symbol: 'BAD SYMBOL!' }, 'illegal chars'],
    [{ symbol: 'ABCDEFGHIJKLMNOPQRSTU' }, '21 chars'],
    [{ symbol: 'bad_symbol' }, 'underscore'],
    [{ symbol: '..' }, 'dotdot — illegal Firestore id'],
    [{ symbol: '.' }, 'dot — illegal Firestore id'],
    [{ symbol: '---' }, 'punctuation only'],
  ])('rejects %j (%s) → 400 INVALID_SYMBOL', async (body: any, _label: string) => {
    const r = await run(ref(), body);
    expect(r.httpStatus).toBe(400);
    expect(r.body).toMatchObject({ ok: false, code: 'INVALID_SYMBOL' });
    expect(r.body.timestamp).toEqual(expect.any(String));
  });

  it.each(['NVDA', 'BRK.B', 'BF-B', 'RDS.A', 'aapl', 'A', 'ABCDEFGHIJKLMNOPQRST'])(
    'accepts symbol form %s → not a 400', async (symbol) => {
      const r = await run(ref(), { symbol });
      expect(r.httpStatus).toBe(202);
      expect(r.body).toMatchObject({ ok: true, status: 'ACCEPTED' });
    },
  );

  it('uppercases the symbol for the doc id and response', async () => {
    const fake = new FakeDb({ exists: false, data: undefined });
    const { deps, collectionPath } = depsWith(fake);
    const docIds: string[] = [];
    const base = fake.db.collection;
    deps.db.collection = ((p: string) => {
      collectionPath.push(p);
      const col = base(p) as any;
      return { doc: (id: string) => { docIds.push(id); return col.doc(id); } };
    }) as any;
    const r = await run(deps, { symbol: 'brk.b' });
    expect(r.body).toMatchObject({ symbol: 'BRK.B' });
    expect(docIds).toEqual(['BRK.B']);
    expect(collectionPath).toEqual([FirestoreCollection.TRACKED_SYMBOLS]);
  });

  it('rejects source >128 chars (after trim) → 400 INVALID_SOURCE', async () => {
    const r = await run(ref(), { symbol: 'NVDA', source: 'x'.repeat(129) });
    expect(r.httpStatus).toBe(400);
    expect(r.body).toMatchObject({ ok: false, code: 'INVALID_SOURCE' });
  });

  it('rejects non-string source → 400 INVALID_SOURCE', async () => {
    const r = await run(ref(), { symbol: 'NVDA', source: 42 });
    expect(r.httpStatus).toBe(400);
    expect(r.body).toMatchObject({ ok: false, code: 'INVALID_SOURCE' });
  });

  it('accepts source at exactly 128 chars', async () => {
    const r = await run(ref(), { symbol: 'NVDA', source: 'x'.repeat(128) });
    expect(r.httpStatus).toBe(202);
  });

  it('padded source that trims to ≤128 is accepted and stored trimmed', async () => {
    const fake = new FakeDb({ exists: false, data: undefined });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA', source: '   savant-web   ' });
    expect(r.httpStatus).toBe(202);
    expect(fake.creates[0][F.SOURCE]).toBe('savant-web');
  });

  it('whitespace-only source is treated as absent (no _source stamped)', async () => {
    const fake = new FakeDb({ exists: false, data: undefined });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA', source: '   ' });
    expect(r.httpStatus).toBe(202);
    expect(fake.creates[0][F.SOURCE]).toBeUndefined();
  });

  it('ignores unknown body fields', async () => {
    const r = await run(ref(), { symbol: 'NVDA', foo: 'bar', nested: { a: 1 } });
    expect(r.httpStatus).toBe(202);
  });
});

describe('addTrackedSymbolCore — doc-state matrix', () => {
  it('no doc → create() minimal doc → 202 ACCEPTED', async () => {
    const fake = new FakeDb({ exists: false, data: undefined });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA' });
    expect(r.httpStatus).toBe(202);
    expect(r.body).toMatchObject({ ok: true, symbol: 'NVDA', status: 'ACCEPTED' });
    expect(fake.creates).toHaveLength(1);
    const doc = fake.creates[0];
    expect(doc[F.SYMBOL]).toBe('NVDA');
    expect(doc[F.IS_ACTIVE]).toBe(true);
    expect(doc[F.CREATED_AT]).toBeDefined();
    expect(doc[F.LAST_UPDATED]).toBeDefined();
    // minimal doc carries no AV fields — absence of `type` is the trigger's search signal
    expect(doc[F.TYPE]).toBeUndefined();
    expect(doc[F.NAME]).toBeUndefined();
    // options-flag defaults applied
    expect(doc.optionsEnabled).toBe(false);
    expect(doc.optionsEnabledHistory).toEqual([]);
    // no _source when not supplied
    expect(doc[F.SOURCE]).toBeUndefined();
  });

  it('no doc + source → _source stamped on the create', async () => {
    const fake = new FakeDb({ exists: false, data: undefined });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA', source: 'savant-web' });
    expect(r.httpStatus).toBe(202);
    expect(fake.creates[0][F.SOURCE]).toBe('savant-web');
  });

  it('active doc, ready status → 200 ALREADY_TRACKED, no writes', async () => {
    const fake = new FakeDb({
      exists: true,
      data: { [F.IS_ACTIVE]: true, [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.READY },
    });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA' });
    expect(r.httpStatus).toBe(200);
    expect(r.body).toMatchObject({ ok: true, status: 'ALREADY_TRACKED' });
    expect(fake.ops).toEqual([]);
  });

  it('active doc, price_data_ready status → ALREADY_TRACKED (in-flight task owns publish)', async () => {
    const fake = new FakeDb({
      exists: true,
      data: { [F.IS_ACTIVE]: true, [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.PRICE_DATA_READY },
    });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA' });
    expect(r.body).toMatchObject({ status: 'ALREADY_TRACKED' });
    expect(fake.ops).toEqual([]);
  });

  it('active doc, no status field → ALREADY_TRACKED', async () => {
    const fake = new FakeDb({ exists: true, data: { [F.IS_ACTIVE]: true, type: 'Equity' } });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA' });
    expect(r.body).toMatchObject({ status: 'ALREADY_TRACKED' });
  });

  it('inactive doc → merge {_isActive:true,_lastUpdated} → 200 REACTIVATED', async () => {
    const fake = new FakeDb({ exists: true, data: { [F.IS_ACTIVE]: false, type: 'Equity' } });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA' });
    expect(r.httpStatus).toBe(200);
    expect(r.body).toMatchObject({ ok: true, status: 'REACTIVATED' });
    expect(fake.sets).toHaveLength(1);
    expect(fake.sets[0].data[F.IS_ACTIVE]).toBe(true);
    expect(fake.sets[0].data[F.LAST_UPDATED]).toBeDefined();
    expect(fake.sets[0].opts).toEqual({ merge: true });
    expect(fake.creates).toHaveLength(0);
    expect(fake.ops).toEqual(['set']);
  });

  it('doc with _isActive absent → REACTIVATED', async () => {
    const fake = new FakeDb({ exists: true, data: { type: 'Equity' } });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA' });
    expect(r.body).toMatchObject({ status: 'REACTIVATED' });
    expect(fake.ops).toEqual(['set']);
  });

  it('reactivate stamps _source when the caller supplies one (new attribution)', async () => {
    const fake = new FakeDb({ exists: true, data: { [F.IS_ACTIVE]: false, type: 'Equity' } });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA', source: 'savant-mobile' });
    expect(r.body).toMatchObject({ status: 'REACTIVATED' });
    expect(fake.sets[0].data[F.SOURCE]).toBe('savant-mobile');
  });

  it.each([TrackedSymbolOnboardingStatus.PENDING, TrackedSymbolOnboardingStatus.ONBOARDING_FAILED])(
    'status %s → delete + create → 202 ACCEPTED', async (status) => {
      const fake = new FakeDb({
        exists: true,
        data: { [F.ONBOARDING_STATUS]: status, [F.IS_ACTIVE]: true },
      });
      const r = await run(depsWith(fake).deps, { symbol: 'NVDA' });
      expect(r.httpStatus).toBe(202);
      expect(r.body).toMatchObject({ status: 'ACCEPTED' });
      expect(fake.ops).toEqual(['delete', 'create']); // delete MUST precede create
    },
  );

  it('ORDERING PIN: onboarding_failed + _isActive:false → recreate, not REACTIVATED', async () => {
    const fake = new FakeDb({
      exists: true,
      data: { [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.ONBOARDING_FAILED, [F.IS_ACTIVE]: false },
    });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA', source: 'retry-2' });
    expect(r.httpStatus).toBe(202);
    expect(r.body).toMatchObject({ status: 'ACCEPTED' });
    expect(fake.ops).toEqual(['delete', 'create']);
    expect(fake.sets).toHaveLength(0);
    // new enrollment = new attribution; stale fields gone with the recreate
    expect(fake.creates[0][F.SOURCE]).toBe('retry-2');
    expect(fake.creates[0][F.ONBOARDING_STATUS]).toBeUndefined();
  });

  it.each([6, 9])('create conflict (code %s) on new add → 202 ACCEPTED (race loser)', async (code) => {
    const fake = new FakeDb({ exists: false, data: undefined });
    fake.createConflictCode = code;
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA' });
    expect(r.httpStatus).toBe(202);
    expect(r.body).toMatchObject({ ok: true, status: 'ACCEPTED' });
  });

  it('non-conflict create error propagates', async () => {
    const fake = new FakeDb({ exists: false, data: undefined });
    fake.db.runTransaction = async () => { throw Object.assign(new Error('boom'), { code: 13 }); };
    await expect(run(depsWith(fake).deps, { symbol: 'NVDA' })).rejects.toThrow('boom');
  });

  it('tolerates unknown doc fields while reading state', async () => {
    const fake = new FakeDb({
      exists: true,
      data: { [F.IS_ACTIVE]: true, mysteryField: { deep: [1, 2] }, [F.ONBOARDING_STATUS]: 'some_future_status' },
    });
    const r = await run(depsWith(fake).deps, { symbol: 'NVDA' });
    expect(r.httpStatus).toBe(200);
    expect(r.body).toMatchObject({ status: 'ALREADY_TRACKED' });
  });
});
