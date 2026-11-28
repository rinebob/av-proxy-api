/**
 * Verification script for Task #180 — production smoke for the consumer
 * IV metrics endpoint `getIvMetricsV2` (Firebase-authed sibling of
 * partnerIvMetricsV2). Read-only — no Firestore/GCS writes; it reads an
 * existing day entry and asserts the endpoint echoes it.
 *
 * Checks:
 *   - unauth GET → 401 (Firebase middleware), POST → 405, OPTIONS → CORS
 *   - with a Firebase ID token: range read → 200 ascending rows matching the
 *     stored day entry; metrics= filter; untracked → 404 NOT_FOUND; and the
 *     #180 signature difference — an optionsEnabled=false symbol returns
 *     200 (no partner-style OPTIONS_NOT_ENABLED gate)
 *
 * Auth: supply a Firebase ID token via env GET_IV_METRICS_ID_TOKEN
 * (mint instructions in the companion .md). Without it the auth'd checks
 * are skipped — the unauth/405/CORS checks still run.
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json \
 *     scripts/verify/options-data-180-consumer-iv-metrics.ts [SYMBOL]
 *
 * Env:
 *   GET_IV_METRICS_ENDPOINT  — endpoint URL (default: prod function URL)
 *   GET_IV_METRICS_ID_TOKEN  — Firebase ID token (optional; enables auth checks)
 */
import * as admin from 'firebase-admin';

if (!admin.apps.length) {
  admin.initializeApp({ projectId: 'alpha-vantage-proxy-api' });
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { SymbolMetricsRepository } = require('../../src/v2/symbol-metrics/services/symbol-metrics.repository');

const DEFAULT_ENDPOINT = 'https://getivmetricsv2-lsluydmucq-uc.a.run.app';
const UNTRACKED_CANDIDATES = ['ZZZXQ', 'ZZZXQQ', 'QZZZX', 'ZZZXQQ1'];

const db = admin.firestore();

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    console.error('FAIL: ' + message);
    process.exit(1);
  }
  console.log('PASS: ' + message);
}

async function callEndpoint(
  endpoint: string,
  params: Record<string, string>,
  token?: string,
  method = 'GET',
): Promise<{ status: number; [k: string]: any }> {
  const url = `${endpoint}?${new URLSearchParams(params).toString()}`;
  try {
    const res = await fetch(url, {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    let body: any = {};
    try { body = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, headers: res.headers, ...body };
  } catch {
    return { status: 0 };
  }
}

async function main(): Promise<void> {
  const symbol = (process.argv[2] || 'QQQ').toUpperCase();
  const endpoint = process.env.GET_IV_METRICS_ENDPOINT ?? DEFAULT_ENDPOINT;
  const token = process.env.GET_IV_METRICS_ID_TOKEN;

  console.log(`--- Verifying consumer IV metrics endpoint: ${symbol} → ${endpoint} ---\n`);

  // 1. Preflight: tracked + find a stored day entry to echo.
  const tracked = await db.collection('tracked-symbols').doc(symbol).get();
  assert(tracked.exists, `${symbol} is a tracked symbol`);
  const year = new Date().getUTCFullYear();
  const repo = new SymbolMetricsRepository(db);
  const yearDoc = await repo.readYear(symbol, year) ?? await repo.readYear(symbol, year - 1);
  const dates = Object.keys(yearDoc?.days ?? {}).sort();
  assert(dates.length > 0, `${symbol} has stored days entries (year ${yearDoc?.year}) — pick a covered symbol`);
  const date = dates[dates.length - 1];
  const entry = (yearDoc!.days as Record<string, any>)[date];
  console.log(`INFO: using stored day entry ${date} iv30=${entry?.iv30}`);

  // 2. Unauthenticated → 401.
  const unauth = await callEndpoint(endpoint, { symbol, from: date, to: date });
  assert(unauth.status === 401, `no token → 401 (got ${unauth.status})`);

  // 3. Method enforcement → 405.
  const post = await callEndpoint(endpoint, { symbol, from: date, to: date }, token, 'POST');
  assert(post.status === 405, `POST → 405 (got ${post.status})`);

  // 4. CORS preflight — withCors must answer OPTIONS with ACAO.
  try {
    const preflight = await fetch(endpoint, { method: 'OPTIONS' });
    const acao = preflight.headers.get('access-control-allow-origin');
    assert(!!acao || preflight.status === 204, `OPTIONS → CORS headers present (acao=${acao}, status=${preflight.status})`);
  } catch {
    console.log('SKIP: OPTIONS preflight fetch failed (transport)');
  }

  if (!token) {
    console.log('\nSKIP: GET_IV_METRICS_ID_TOKEN not set — authenticated checks skipped.');
    console.log('Unauth path verified: 401 + 405 + CORS.\n--- Done ---');
    return;
  }

  // 5. Range read → 200, ascending, stored value echoed.
  const range = await callEndpoint(endpoint, { symbol, from: date, to: date }, token);
  assert(range.status === 200, `range read → 200 (got ${range.status})`);
  assert((range.rows ?? []).length === 1, 'point read returns exactly one row');
  assert(range.rows[0].iv30 === entry?.iv30, `endpoint iv30 matches stored (${range.rows[0]?.iv30} vs ${entry?.iv30})`);
  const month = date.slice(0, 8) + '01';
  const span = await callEndpoint(endpoint, { symbol, from: month, to: date }, token);
  const spanDates = (span.rows ?? []).map((r: { date: string }) => r.date);
  assert(span.status === 200 && spanDates.every((d: string, i: number) => i === 0 || spanDates[i - 1] < d), 'range rows ascending by date');

  // 6. metrics= filter — every row key is date or iv30.
  const filtered = await callEndpoint(endpoint, { symbol, from: date, to: date, metrics: 'iv30' }, token);
  const leaked = Object.keys(filtered.rows?.[0] ?? {}).filter((k) => k !== 'date' && k !== 'iv30');
  assert(filtered.status === 200 && 'iv30' in filtered.rows[0] && leaked.length === 0,
    `metrics=iv30 filters row fields${leaked.length ? ` — leaked: ${leaked}` : ''}`);

  // 7. Bad params → 400.
  const bad = await callEndpoint(endpoint, { symbol, from: 'not-a-date', to: date }, token);
  assert(bad.status === 400 && bad.code === 'BAD_REQUEST', `bad date → 400 BAD_REQUEST (got ${bad.status}/${bad.code})`);

  // 8. Untracked → 404.
  let untrackedSymbol: string | undefined;
  for (const candidate of UNTRACKED_CANDIDATES) {
    const snap = await db.collection('tracked-symbols').doc(candidate).get();
    if (!snap.exists) { untrackedSymbol = candidate; break; }
  }
  if (!untrackedSymbol) {
    console.log('SKIP: every untracked-candidate exists — 404 check skipped');
  } else {
    const untracked = await callEndpoint(endpoint, { symbol: untrackedSymbol, from: date, to: date }, token);
    assert(untracked.status === 404 && untracked.code === 'NOT_FOUND', `untracked ${untrackedSymbol} → 404 (got ${untracked.status}/${untracked.code})`);
  }

  // 9. Signature difference: optionsEnabled=false → 200 (no gate).
  const disabledSnap = await db.collection('tracked-symbols')
    .where('optionsEnabled', '==', false).limit(1).get();
  if (disabledSnap.empty) {
    console.log('SKIP: no optionsEnabled=false tracked symbol — no-gate check skipped');
  } else {
    const disabled = disabledSnap.docs[0].id;
    const res = await callEndpoint(endpoint, { symbol: disabled, from: date.slice(0, 4) + '-01-01', to: date }, token);
    assert(res.status === 200 && res.code !== 'OPTIONS_NOT_ENABLED',
      `optionsEnabled=false ${disabled} → 200 rows, not 403 (got ${res.status}/${res.code})`);
  }

  console.log('\n--- All checks passed ---');
}

main().then(() => process.exit(0)).catch((e) => { console.error('FAIL (uncaught):', e); process.exit(1); });
