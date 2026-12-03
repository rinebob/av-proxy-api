/**
 * partner-297-add-tracked-endpoint.ts — verification for Task #297
 * (partnerAddTrackedSymbolV2 endpoint).
 *
 * Read-only: exercises the REAL compiled `addTrackedSymbolCore` against a
 * stubbed doc handle across the full doc-state matrix + request validation,
 * and verifies the endpoint shell wiring by static source check:
 *   - exported from index.ts as partnerAddTrackedSymbolV2
 *   - function options carry NO ALPHAVANTAGE_API_KEY secret
 *   - withCors + authenticateRequestEither + partner-handler-base secrets
 *
 * Run: cd functions && npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/partner-297-add-tracked-endpoint.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import {
  TRACKED_SYMBOL_V2_FIELDS as F,
  TrackedSymbolOnboardingStatus,
} from '@shared/alpha-vantage';
import { addTrackedSymbolCore } from '../../src/v2/partner/add-tracked-symbol.core';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, extra?: string) {
  if (cond) { passed++; console.log(`PASS: ${name}`); }
  else { failed++; console.log(`FAIL: ${name}${extra ? ` — ${extra}` : ''}`); }
}

class StubDb {
  docState: { exists: boolean; data: any };
  ops: string[] = []; creates: any[] = []; sets: any[] = [];
  createConflictCode: number | null = null;
  constructor(snap: { exists: boolean; data: any }) { this.docState = { ...snap }; }
  readonly ref = {
    get: async () => ({ exists: this.docState.exists, id: 'X', data: () => this.docState.data }),
    set: async (d: any, o: any) => { this.ops.push('set'); this.sets.push({ d, o }); },
    delete: async () => { this.ops.push('delete'); this.docState.exists = false; },
    create: async (d: any) => { this.ops.push('create'); this.creates.push(d); },
  };
  readonly db = {
    collection: () => ({ doc: () => this.ref }) as any,
    runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> =>
      fn({
        get: async () => ({ exists: this.docState.exists, id: 'X', data: () => this.docState.data }),
        create: (_r: any, d: any) => {
          this.ops.push('create'); this.creates.push(d);
          if (this.createConflictCode !== null || this.docState.exists) throw Object.assign(new Error('conflict'), { code: this.createConflictCode ?? 9 });
          this.docState = { exists: true, data: d };
        },
        set: (_r: any, d: any, o: any) => { this.ops.push('set'); this.sets.push({ d, o }); this.docState = { exists: true, data: { ...this.docState.data, ...d } }; },
        delete: (_r: any) => { this.ops.push('delete'); this.docState = { exists: false, data: undefined }; },
      }),
  };
}
const depsFor = (stub: StubDb) => ({ db: stub.db as any, logger: { info: () => {}, warn: () => {} } });

async function main() {
  console.log('--- Verifying partnerAddTrackedSymbolV2 endpoint (Task #297) ---\n');

  // -- Validation
  let r = await addTrackedSymbolCore({}, depsFor(new StubDb({ exists: false, data: undefined })));
  check('missing symbol → 400 INVALID_SYMBOL', r.httpStatus === 400 && (r.body as any).code === 'INVALID_SYMBOL');
  r = await addTrackedSymbolCore({ symbol: 'BAD SYMBOL!' }, depsFor(new StubDb({ exists: false, data: undefined })));
  check('illegal chars → 400 INVALID_SYMBOL', r.httpStatus === 400 && (r.body as any).code === 'INVALID_SYMBOL');
  r = await addTrackedSymbolCore({ symbol: 'NVDA', source: 'x'.repeat(129) }, depsFor(new StubDb({ exists: false, data: undefined })));
  check('source >128 → 400 INVALID_SOURCE', r.httpStatus === 400 && (r.body as any).code === 'INVALID_SOURCE');

  // -- Matrix: no doc → ACCEPTED + minimal doc shape
  const fresh = new StubDb({ exists: false, data: undefined });
  r = await addTrackedSymbolCore({ symbol: 'brk.b', source: 'savant-web' }, depsFor(fresh));
  const doc = fresh.creates[0];
  check('no doc → 202 ACCEPTED', r.httpStatus === 202 && (r.body as any).status === 'ACCEPTED');
  check('symbol uppercased in doc + response', doc[F.SYMBOL] === 'BRK.B' && (r.body as any).symbol === 'BRK.B');
  check('minimal doc: active + timestamps + flag defaults, no AV fields, _source stamped',
    doc[F.IS_ACTIVE] === true && doc[F.CREATED_AT] !== undefined && doc[F.LAST_UPDATED] !== undefined &&
    doc.optionsEnabled === false && Array.isArray(doc.optionsEnabledHistory) &&
    doc[F.TYPE] === undefined && doc[F.NAME] === undefined && doc[F.SOURCE] === 'savant-web');

  // -- Matrix: active/ready → ALREADY_TRACKED no writes
  const ready = new StubDb({ exists: true, data: { [F.IS_ACTIVE]: true, [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.READY } });
  r = await addTrackedSymbolCore({ symbol: 'NVDA' }, depsFor(ready));
  check('ready+active → 200 ALREADY_TRACKED, no writes', r.httpStatus === 200 && (r.body as any).status === 'ALREADY_TRACKED' && ready.ops.length === 0);

  const pdr = new StubDb({ exists: true, data: { [F.IS_ACTIVE]: true, [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.PRICE_DATA_READY } });
  r = await addTrackedSymbolCore({ symbol: 'NVDA' }, depsFor(pdr));
  check('price_data_ready+active → ALREADY_TRACKED (in-flight task owns publish)', (r.body as any).status === 'ALREADY_TRACKED' && pdr.ops.length === 0);

  // -- Matrix: inactive → REACTIVATED merge
  const inactive = new StubDb({ exists: true, data: { [F.IS_ACTIVE]: false, type: 'Equity' } });
  r = await addTrackedSymbolCore({ symbol: 'NVDA' }, depsFor(inactive));
  check('inactive → 200 REACTIVATED via merge {_isActive:true}', r.httpStatus === 200 && (r.body as any).status === 'REACTIVATED' && inactive.ops.join(',') === 'set' && inactive.sets[0].d[F.IS_ACTIVE] === true && inactive.sets[0].o?.merge === true);

  // -- Matrix: pending/failed → delete + create (ordering pin)
  const failedInactive = new StubDb({ exists: true, data: { [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.ONBOARDING_FAILED, [F.IS_ACTIVE]: false } });
  r = await addTrackedSymbolCore({ symbol: 'NVDA' }, depsFor(failedInactive));
  check('onboarding_failed + inactive → recreate (NOT reactivated)', r.httpStatus === 202 && failedInactive.ops.join(',') === 'delete,create' && failedInactive.sets.length === 0);
  const pending = new StubDb({ exists: true, data: { [F.ONBOARDING_STATUS]: TrackedSymbolOnboardingStatus.PENDING, [F.IS_ACTIVE]: true } });
  r = await addTrackedSymbolCore({ symbol: 'NVDA' }, depsFor(pending));
  check('pending → recreate → 202 ACCEPTED', r.httpStatus === 202 && pending.ops.join(',') === 'delete,create');

  // -- Race: create() ALREADY_EXISTS → ACCEPTED
  const race = new StubDb({ exists: false, data: undefined });
  race.createConflictCode = 6;
  r = await addTrackedSymbolCore({ symbol: 'NVDA' }, depsFor(race));
  check('create conflict → 202 ACCEPTED (race loser)', r.httpStatus === 202 && (r.body as any).status === 'ACCEPTED');

  // -- Shell wiring (static source checks)
  const shellSrc = readFileSync(join(__dirname, '../../src/v2/partner/add-tracked-symbol-partner.ts'), 'utf-8');
  const indexSrc = readFileSync(join(__dirname, '../../src/index.ts'), 'utf-8');
  check('shell exports partnerAddTrackedSymbolV2', /export const partnerAddTrackedSymbolV2\s*=/.test(shellSrc));
  check('index.ts exports partnerAddTrackedSymbolV2', indexSrc.includes("export { partnerAddTrackedSymbolV2 } from './v2/partner/add-tracked-symbol-partner';"));
  check('NO ALPHAVANTAGE_API_KEY in shell options', !shellSrc.includes('ALPHAVANTAGE'));
  check('shell is SA-only: authenticateServiceAccount, no withCors (no browser preflight)', shellSrc.includes('authenticateServiceAccount(') && !shellSrc.includes('withCors'));
  check('shell carries partner SA+audience secrets', shellSrc.includes('allowedServiceAccounts') && shellSrc.includes('expectedGoogleAudience'));
  check('non-POST (incl. OPTIONS) → 405, no CORS preflight', shellSrc.includes("req.method !== 'POST'") && shellSrc.includes('405'));

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
  console.log('=== All verification checks passed ===');
}

main().catch((e) => { console.error('Verification crashed:', e); process.exit(1); });
