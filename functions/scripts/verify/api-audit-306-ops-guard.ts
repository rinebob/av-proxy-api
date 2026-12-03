/**
 * Verification script for Task #306 — ops-surface secret-guard convergence.
 *
 * Confirms every x-admin-secret ops trigger against the DEPLOYED prod
 * functions:
 *   1. Missing x-admin-secret  → 401 + {ok:false,error:'Unauthorized'}
 *   2. Wrong x-admin-secret    → 401 + {ok:false,error:'Unauthorized'}
 *
 * Read-only: every request is rejected inside the shared requireAdminSecret
 * guard, so no trigger body ever runs and nothing reads or writes prod data.
 *
 * Optional positive probe: if HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET is set
 * in the environment, one extra POST sends it to
 * getHistoricalOptionsCorpusCoverage with {symbols:[]} — documented zero-write
 * ("an explicit empty list reports nothing") — and expects a NON-401 response.
 * This closes the false-green hole where a trigger deployed without its
 * secrets binding returns 401 to every request and all reject-checks pass.
 * Other triggers are never sent a valid secret: it would fire real work.
 *
 * Run after deploy — the 401 contract applies only once this change is live.
 *
 * Usage: npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-306-ops-guard.ts
 */

export {};

const RUN_APP = '-lsluydmucq-uc.a.run.app';

const ENDPOINTS = [
  'triggerFullBackfillJobs',
  'triggerHistoricalOptionsPilot',
  'triggerHistoricalOptionsTimeSeriesBuild',
  'triggerDeltaPickMaterialize',
  'getHistoricalOptionsCorpusCoverage',
  'backfillSwingSets',
];

let failures = 0;
function check(condition: boolean, message: string): void {
  if (!condition) {
    failures++;
    console.error(`FAIL: ${message}`);
  } else {
    console.log(`PASS: ${message}`);
  }
}

async function post(fn: string, secret?: string, body = '{}'): Promise<{ status: number; body: any }> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`https://${fn.toLowerCase()}${RUN_APP}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(secret !== undefined ? { 'x-admin-secret': secret } : {}),
        },
        body,
      });
      const resBody = await res.json().catch(() => undefined);
      return { status: res.status, body: resBody };
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function main(): Promise<void> {
  for (const fn of ENDPOINTS) {
    const missing = await post(fn);
    check(missing.status === 401, `${fn}: missing secret -> 401 (got ${missing.status})`);
    check(missing.body?.ok === false && missing.body?.error === 'Unauthorized',
      `${fn}: missing-secret envelope {ok:false,error:'Unauthorized'} (got ${JSON.stringify(missing.body)})`);

    const wrong = await post(fn, 'definitely-wrong');
    check(wrong.status === 401, `${fn}: wrong secret -> 401 (got ${wrong.status})`);
    check(wrong.body?.ok === false && wrong.body?.error === 'Unauthorized',
      `${fn}: wrong-secret envelope {ok:false,error:'Unauthorized'} (got ${JSON.stringify(wrong.body)})`);
  }

  // Optional positive probe — only the coverage endpoint is safe to hit with
  // a real secret ({symbols:[]} is documented zero-write).
  const coverageSecret = process.env.HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET;
  if (coverageSecret) {
    const ok = await post('getHistoricalOptionsCorpusCoverage', coverageSecret, '{"symbols":[]}');
    check(ok.status !== 401,
      `getHistoricalOptionsCorpusCoverage: valid secret -> guard passes (got ${ok.status})`);
  } else {
    console.log('SKIP: HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET unset — positive-path probe skipped');
  }

  console.log(failures === 0
    ? `\nALL CHECKS PASSED — ${ENDPOINTS.length} ops triggers x 4 assertions`
    : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('verify failed:', e);
  process.exit(1);
});
