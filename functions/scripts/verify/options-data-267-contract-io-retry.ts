/**
 * Verify script for Task #267 — validates the transient-error classifier
 * (`isTransientGcsError` in services/gcs-retry.ts) against REAL production
 * builder.read.error / builder.write.error log entries, not mocked strings.
 *
 * What it proves: the error classes that actually drop contract
 * observations in prod are the ones the new retry path treats as transient.
 * If a meaningful share of real failures classify as PERMANENT, the retry
 * fix would fail-fast on them and the gaps would persist — this check
 * catches that mismatch before relying on the fix.
 *
 * Usage:
 *   cd functions
 *   $env:GCLOUD_PROJECT='alpha-vantage-proxy-api'
 *   npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json `
 *     scripts/verify/options-data-267-contract-io-retry.ts
 *
 *   --since ISO   log window start (default: 14 days ago)
 *   --until ISO   log window end   (default: now)
 *   --limit N     max error entries read (default 25000; truncation FAILs)
 *
 * Read-only — prod log reads only, nothing is enqueued or written.
 * Pass: >= 90% of real errors classify as transient; permanent offenders
 * are printed for classifier triage and saved to
 * .devin/tmp/options-data-267-io-errors.json.
 */
import { GoogleAuth } from 'google-auth-library';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { isTransientGcsError } from '../../src/v2/historical-options-corpus/services/gcs-retry';

const PROJECT = 'alpha-vantage-proxy-api';
const DEFAULT_LIMIT = 25000;
const TRANSIENT_SHARE_TARGET = 0.9;

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

let failures = 0;
function check(ok: boolean, label: string, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

interface ErrorObservation {
  event: string;
  symbol: string;
  contractID: string;
  error: string;
  transient: boolean;
}

async function readErrorEntries(
  since: string,
  until: string,
  limit: number,
): Promise<{ payloads: unknown[]; truncated: boolean }> {
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/logging.read'] });
  const filter =
    'jsonPayload.component="time-series-builder" AND ' +
    '(jsonPayload.event="builder.read.error" OR jsonPayload.event="builder.write.error") AND ' +
    `timestamp>="${since}" AND timestamp<="${until}"`;

  const fetchPage = async (pageSize: number, pageToken?: string) => {
    const body = JSON.stringify({
      resourceNames: [`projects/${PROJECT}`],
      filter,
      orderBy: 'timestamp asc',
      pageSize,
      ...(pageToken ? { pageToken } : {}),
    });
    for (let attempt = 0; ; attempt++) {
      const token = await auth.getAccessToken();
      const res = await fetch('https://logging.googleapis.com/v2/entries:list', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body,
      });
      if (res.ok) {
        return (await res.json()) as { entries?: Array<{ jsonPayload?: unknown }>; nextPageToken?: string };
      }
      if ((res.status === 429 || res.status === 503) && attempt < 5) {
        const wait = 65_000 + attempt * 15_000;
        console.log(`  logging ${res.status} — waiting ${wait / 1000}s before retry ${attempt + 1}/5`);
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      throw new Error(`logging entries:list ${res.status}: ${await res.text()}`);
    }
  };

  const payloads: unknown[] = [];
  let pageToken: string | undefined;
  let emptyPages = 0;
  while (payloads.length < limit) {
    const data = await fetchPage(Math.min(1000, limit - payloads.length), pageToken);
    if (data.entries?.length) {
      payloads.push(...data.entries.map((e) => e.jsonPayload));
      emptyPages = 0;
    } else if (++emptyPages > 3) {
      return { payloads, truncated: true };
    }
    pageToken = data.nextPageToken;
    if (!pageToken) return { payloads, truncated: false };
  }
  return { payloads, truncated: true };
}

async function main() {
  const project = process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT;
  if (project !== PROJECT) {
    console.error(`FAIL: run with GCLOUD_PROJECT=${PROJECT} (got '${project ?? 'unset'}').`);
    process.exit(1);
  }

  const since = arg('--since') ?? new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString();
  const until = arg('--until') ?? new Date().toISOString();
  const limitArg = arg('--limit');
  const limit = limitArg ? parseInt(limitArg, 10) : DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit <= 0) {
    console.error(`FAIL: --limit must be a positive integer (got '${limitArg}').`);
    process.exit(1);
  }

  console.log(`mode: classify real prod io errors (read-only)`);
  console.log(`log window: ${since} .. ${until}`);

  const { payloads, truncated } = await readErrorEntries(since, until, limit);
  console.log(`\nerror entries read: ${payloads.length}`);
  check(!truncated, 'log read did not truncate', `${payloads.length}/${limit}`);
  check(payloads.length > 0, 'found io error entries in window');

  const observations: ErrorObservation[] = [];
  for (const p of payloads) {
    const meta = (p ?? {}) as Record<string, unknown>;
    observations.push({
      event: String(meta.event ?? ''),
      symbol: String(meta.symbol ?? ''),
      contractID: String(meta.contractID ?? ''),
      error: String(meta.error ?? ''),
      transient: isTransientGcsError(meta.error),
    });
  }

  const transientCount = observations.filter((o) => o.transient).length;
  const share = observations.length ? transientCount / observations.length : 0;
  console.log(`transient: ${transientCount}/${observations.length} (${(share * 100).toFixed(1)}%)`);
  check(share >= TRANSIENT_SHARE_TARGET, 'classifier covers the real prod error mix', `target ${TRANSIENT_SHARE_TARGET * 100}%`);

  const permanent = observations.filter((o) => !o.transient);
  if (permanent.length) {
    console.log('\npermanent-classified (classifier triage):');
    const seen = new Set<string>();
    for (const o of permanent.slice(0, 20)) {
      const key = o.error.slice(0, 120);
      if (seen.has(key)) continue;
      seen.add(key);
      console.log(`  ${o.symbol} ${o.contractID}: ${o.error.slice(0, 160)}`);
    }
  }

  const outFile = join(__dirname, '../../../.devin/tmp/options-data-267-io-errors.json');
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(
    outFile,
    JSON.stringify(
      { generatedAt: new Date().toISOString(), since, until, limit, truncated, transientCount, total: observations.length, observations },
      null,
      2,
    ),
  );
  console.log(`\nfull classification written: ${outFile}`);

  if (failures) {
    console.log(`\n=== ${failures} check(s) FAILED ===`);
    process.exitCode = 1;
  } else {
    console.log('\n=== All verification checks passed ===');
  }
}

main()
  .catch((e) => {
    console.error('\n=== Verification FAILED ===');
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    // The GoogleAuth credential chain keeps sockets alive — exit explicitly.
    setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
  });
