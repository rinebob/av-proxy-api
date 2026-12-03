/**
 * Verification script for Task #307 — partner surface migration to SA-only auth.
 *
 * Confirms every migrated partner endpoint against the DEPLOYED prod functions:
 *   1. No Authorization header        → 401 UNAUTHENTICATED, partner envelope,
 *                                       and NO Access-Control-Allow-Origin header.
 *   2. Firebase-issuer JWT (forged)   → 403 FORBIDDEN + no ACAO. The helper
 *                                       short-circuits on iss=securetoken.google.com,
 *                                       so a forged token suffices — no tokeninfo call.
 *   3. Google-issuer JWT (forged)     → 401 UNAUTHENTICATED + no ACAO. Reaching
 *                                       tokeninfo (rather than a 500) also proves the
 *                                       ALLOWED_SERVICE_ACCOUNT_EMAILS /
 *                                       EXPECTED_GOOGLE_AUDIENCE secrets resolve —
 *                                       partnerDataReadyPublishV2's previously-dead
 *                                       OIDC path is covered by this check.
 *   4. OPTIONS preflight              → 405 + no ACAO. The withCors wrapper is gone;
 *                                       preflights must no longer get a 204.
 *
 * Read-only: every check is rejected inside the auth gate — no endpoint body
 * ever runs, so nothing reads or writes prod data. The allowlisted-SA positive
 * path cannot be forged and is covered by the post-deploy impersonated-SA
 * smoke (see api-audit-307.md).
 *
 * partnerTechnicalIndicatorsV2 is intentionally NOT in this list — it stays
 * dual-auth until the FE swap (Task #309).
 *
 * Usage: npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-307-partner-migration.ts
 */

const RUN_APP = '-lsluydmucq-uc.a.run.app';

interface Endpoint {
  fn: string;
  method: 'GET' | 'POST';
}

const ENDPOINTS: Endpoint[] = [
  { fn: 'partnerTimeSeriesV2', method: 'GET' },
  { fn: 'partnerListTrackedSymbolsV2', method: 'GET' },
  { fn: 'partnerAddTrackedSymbolV2', method: 'POST' },
  { fn: 'partnerDataReadyPublishV2', method: 'POST' },
  { fn: 'partnerMarketHolidays', method: 'GET' },
  { fn: 'partnerIntradaySnapshotV2', method: 'POST' },
  { fn: 'partnerCompanyOverviewV2', method: 'GET' },
  { fn: 'partnerHistoricalOptionsV2', method: 'GET' },
  { fn: 'partnerIvMetricsV2', method: 'GET' },
  { fn: 'partnerIvRankV2', method: 'GET' },
  { fn: 'partnerHistoricalOptionsContractV2', method: 'GET' },
  { fn: 'partnerListContractsV2', method: 'GET' },
  { fn: 'partnerContractCatalogV2', method: 'GET' },
  { fn: 'partnerContractAvailabilityV1', method: 'GET' },
  { fn: 'partnerSpreadTimeSeries', method: 'POST' },
  { fn: 'partnerSpreadTimeSeriesBatch', method: 'POST' },
  { fn: 'partnerOptionsDeltaPicksV1', method: 'GET' },
];

function fakeJwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${enc({ alg: 'RS256' })}.${enc(payload)}.sig`;
}

const FIREBASE_JWT = fakeJwt({
  iss: 'https://securetoken.google.com/alpha-vantage-proxy-api',
  aud: 'alpha-vantage-proxy-api',
  sub: 'uid-123',
});
const OIDC_JWT = fakeJwt({
  iss: 'https://accounts.google.com',
  aud: 'https://example.com/aud',
  email: 'nobody@example.com',
});

let failures = 0;
function check(condition: boolean, message: string): void {
  if (!condition) {
    failures++;
    console.error(`FAIL: ${message}`);
  } else {
    console.log(`PASS: ${message}`);
  }
}

async function call(ep: Endpoint, token?: string, method: 'GET' | 'POST' | 'OPTIONS' = ep.method): Promise<{ status: number; body: any; acao: string | null }> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await callOnce(ep, token, method);
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function callOnce(ep: Endpoint, token?: string, method: 'GET' | 'POST' | 'OPTIONS' = ep.method): Promise<{ status: number; body: any; acao: string | null }> {
  const res = await fetch(`https://${ep.fn.toLowerCase()}${RUN_APP}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    },
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
  const body = await res.json().catch(() => undefined);
  return { status: res.status, body, acao: res.headers.get('access-control-allow-origin') };
}

async function main(): Promise<void> {
  for (const ep of ENDPOINTS) {
    const unauth = await call(ep);
    check(unauth.status === 401, `${ep.fn}: unauthenticated -> 401 (got ${unauth.status})`);
    check(unauth.body?.ok === false && unauth.body?.code === 'UNAUTHENTICATED',
      `${ep.fn}: unauthenticated envelope code UNAUTHENTICATED (got ${JSON.stringify(unauth.body?.code)})`);
    check(unauth.acao === null, `${ep.fn}: unauthenticated response carries no ACAO header`);

    const fb = await call(ep, FIREBASE_JWT);
    check(fb.status === 403, `${ep.fn}: Firebase-issuer token -> 403 (got ${fb.status})`);
    check(fb.body?.ok === false && fb.body?.code === 'FORBIDDEN',
      `${ep.fn}: Firebase rejection code FORBIDDEN (got ${JSON.stringify(fb.body?.code)})`);
    check(fb.acao === null, `${ep.fn}: Firebase rejection carries no ACAO header`);

    const oidc = await call(ep, OIDC_JWT);
    check(oidc.status === 401, `${ep.fn}: forged OIDC token -> 401 UNAUTHENTICATED (got ${oidc.status}; 500 means secrets unresolved)`);
    check(oidc.body?.ok === false && oidc.body?.code === 'UNAUTHENTICATED',
      `${ep.fn}: OIDC rejection code UNAUTHENTICATED (got ${JSON.stringify(oidc.body?.code)})`);
    check(oidc.acao === null, `${ep.fn}: OIDC rejection carries no ACAO header`);

    const opts = await call(ep, undefined, 'OPTIONS');
    check(opts.status === 405, `${ep.fn}: OPTIONS preflight -> 405 (got ${opts.status}; 204 means withCors regressed)`);
    check(opts.acao === null, `${ep.fn}: OPTIONS response carries no ACAO header`);
  }

  console.log(failures === 0
    ? `\nALL CHECKS PASSED — ${ENDPOINTS.length} endpoints x 11 assertions`
    : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
