/**
 * Verification script for Task #305 — requireOptionsEnabled gate.
 *
 * Confirms the gate against the REAL prod tracked_symbols collection
 * (read-only): discovers a live options-enabled symbol via the same query
 * the corpus pipelines use, asserts the gate passes it, then asserts a
 * nonexistent symbol gets the 404 NOT_FOUND envelope.
 *
 * Read-only — writes nothing. Requires ADC with Firestore read on
 * alpha-vantage-proxy-api (e.g. `gcloud auth application-default login`).
 *
 * Usage: npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-305-options-gate.ts
 *        GCLOUD_PROJECT=alpha-vantage-proxy-api may be required for ADC project resolution.
 */
import { db } from '../../src/firebase-admin-init';
import { FirestoreCollection } from '@shared/firestore';
import { TRACKED_SYMBOL_V2_FIELDS } from '@shared/alpha-vantage';
import { requireOptionsEnabled } from '../../src/v2/partner/partner-handler-base';

interface MockRes {
  statusCode: number;
  body: any;
  status: (n: number) => MockRes;
  json: (b: any) => MockRes;
}

function mockRes(): MockRes {
  const res: MockRes = {
    statusCode: 0,
    body: undefined,
    status(n: number) { res.statusCode = n; return res; },
    json(b: any) { res.body = b; return res; },
  };
  return res;
}

let failures = 0;
function check(condition: boolean, message: string): void {
  if (!condition) {
    failures++;
    console.error(`FAIL: ${message}`);
  } else {
    console.log(`PASS: ${message}`);
  }
}

async function main(): Promise<void> {
  console.log('--- Discovering a live options-enabled symbol (prod read) ---');
  const snap = await db
    .collection(FirestoreCollection.TRACKED_SYMBOLS)
    .where(TRACKED_SYMBOL_V2_FIELDS.OPTIONS_ENABLED, '==', true)
    .limit(1)
    .get();
  check(!snap.empty, 'at least one options-enabled symbol exists in prod tracked_symbols');
  if (snap.empty) {
    console.log('\n=== Cannot proceed without an enabled symbol ===');
    process.exit(1);
  }
  const enabledSymbol = snap.docs[0].id;
  console.log(`Using symbol: ${enabledSymbol}`);

  console.log('\n--- Check A: enabled symbol passes the gate ---');
  const resA = mockRes();
  const allowed = await requireOptionsEnabled(enabledSymbol, resA as any);
  check(allowed === true, `requireOptionsEnabled('${enabledSymbol}') returns true`);
  check(resA.statusCode === 0, 'no error response written on success');

  console.log('\n--- Check B: untracked symbol gets 404 NOT_FOUND ---');
  const resB = mockRes();
  const allowedB = await requireOptionsEnabled('VERIFY_NOT_A_SYMBOL', resB as any);
  check(allowedB === false, 'untracked symbol rejected');
  check(resB.statusCode === 404, `status 404 (got ${resB.statusCode})`);
  check(resB.body?.code === 'NOT_FOUND', `code NOT_FOUND (got ${resB.body?.code})`);
  check(resB.body?.ok === false, 'partner error envelope ok:false');
  check(typeof resB.body?.timestamp === 'string', 'partner error envelope has timestamp');

  console.log(failures === 0 ? '\n=== All verification checks passed ===' : `\n=== ${failures} check(s) FAILED ===`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('FATAL:', e); process.exit(1); });
