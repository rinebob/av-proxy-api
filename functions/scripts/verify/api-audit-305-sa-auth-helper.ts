/**
 * Verification script for Task #305 — authenticateServiceAccount helper.
 *
 * Confirms the SA-only partner auth gate against REAL paths — the actual
 * Google tokeninfo endpoint and the actual secret/config resolution — not
 * mocked deps. Covers the fail-closed audience contract, the real tokeninfo
 * rejection path, and the Firebase-token short-circuit.
 *
 * Read-only: sends one bogus token to Google tokeninfo; writes nothing.
 * Optionally uses `gcloud auth print-identity-token` for a real-token check.
 *
 * Usage: npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-305-sa-auth-helper.ts
 */
import { execSync } from 'child_process';
import {
  authenticateServiceAccount,
  validateGoogleOidcToken,
} from '../../src/v2/utils/auth';
import type { ServiceAccountAuthDeps } from '../../src/v2/utils/auth';
import type { Request, Response } from 'express';

interface MockRes {
  statusCode: number;
  body: any;
  headers: Record<string, string>;
  status: (n: number) => MockRes;
  json: (b: any) => MockRes;
  setHeader: (k: string, v: string) => void;
}

function mockRes(): MockRes {
  const res: MockRes = {
    statusCode: 0,
    body: undefined,
    headers: {},
    status(n: number) { res.statusCode = n; return res; },
    json(b: any) { res.body = b; return res; },
    setHeader(k: string, v: string) { res.headers[k] = v; },
  };
  return res;
}

function fakeJwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${enc({ alg: 'RS256' })}.${enc(payload)}.sig`;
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
  console.log('--- Check A: fail-closed audience (real secret resolution) ---');
  // Local env has no EXPECTED_GOOGLE_AUDIENCE secret mounted — the helper must
  // reject 500 INTERNAL_ERROR rather than silently skipping aud enforcement.
  const resA = mockRes();
  const outA = await authenticateServiceAccount(
    { headers: { authorization: 'Bearer x.y.z' } } as unknown as Request,
    resA as unknown as Response,
    { now: () => new Date('2026-11-29T00:00:00Z') },
  );
  check(outA === null, 'rejects when audience config is unavailable');
  check(resA.statusCode === 500, `status 500 fail-closed (got ${resA.statusCode})`);
  check(resA.body?.code === 'INTERNAL_ERROR', `code INTERNAL_ERROR (got ${resA.body?.code})`);
  check(!resA.headers['Access-Control-Allow-Origin'], 'no ACAO header emitted');

  console.log('\n--- Check B: real Google tokeninfo rejection path ---');
  // Real validateToken (network call to oauth2.googleapis.com/tokeninfo) with
  // a syntactically non-Firebase garbage token → Google rejects → 401.
  const resB = mockRes();
  const depsB: ServiceAccountAuthDeps = {
    getExpectedAudiences: () => ['https://expected.example.com'],
    getAllowedServiceAccountEmails: () => ['allowed@example.iam.gserviceaccount.com'],
  };
  const outB = await authenticateServiceAccount(
    { headers: { authorization: `Bearer ${fakeJwt({ iss: 'accounts.google.com' })}` } } as unknown as Request,
    resB as unknown as Response,
    depsB,
  );
  check(outB === null, 'garbage token rejected via real tokeninfo');
  check(resB.statusCode === 401, `status 401 (got ${resB.statusCode})`);
  check(resB.body?.code === 'UNAUTHENTICATED', `code UNAUTHENTICATED (got ${resB.body?.code})`);

  console.log('\n--- Check C: Firebase token short-circuit ---');
  let tokeninfoCalls = 0;
  const resC = mockRes();
  const depsC: ServiceAccountAuthDeps = {
    ...depsB,
    validateToken: async (t: string) => { tokeninfoCalls++; return validateGoogleOidcToken(t); },
  };
  const firebaseJwt = fakeJwt({
    iss: 'https://securetoken.google.com/alpha-vantage-proxy-api',
    aud: 'alpha-vantage-proxy-api',
  });
  const outC = await authenticateServiceAccount(
    { headers: { authorization: `Bearer ${firebaseJwt}` } } as unknown as Request,
    resC as unknown as Response,
    depsC,
  );
  check(outC === null, 'Firebase token rejected');
  check(resC.statusCode === 403, `status 403 (got ${resC.statusCode})`);
  check(tokeninfoCalls === 0, 'tokeninfo never called for Firebase tokens');

  console.log('\n--- Check D (optional): real OIDC token end-to-end ---');
  let realToken = '';
  try {
    realToken = execSync('gcloud auth print-identity-token', { encoding: 'utf8' }).trim();
  } catch {
    console.log('SKIP: gcloud identity token unavailable — skipping real-token check');
  }
  if (realToken) {
    // Real token validates through real tokeninfo; aud gate must still fire.
    const resD = mockRes();
    const outD = await authenticateServiceAccount(
      { headers: { authorization: `Bearer ${realToken}` } } as unknown as Request,
      resD as unknown as Response,
      depsB, // expects 'https://expected.example.com' — a real token's aud won't match
    );
    check(outD === null, 'real token rejected on audience mismatch');
    check(resD.statusCode === 403, `status 403 aud_mismatch (got ${resD.statusCode})`);
    check(resD.body?.code === 'FORBIDDEN', `code FORBIDDEN (got ${resD.body?.code})`);
  }

  console.log(failures === 0 ? '\n=== All verification checks passed ===' : `\n=== ${failures} check(s) FAILED ===`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('FATAL:', e); process.exit(1); });
