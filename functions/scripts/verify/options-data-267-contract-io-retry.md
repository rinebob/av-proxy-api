# options-data-267-contract-io-retry

Verification script for Task #267 — validates that the transient-error
classifier (`isTransientGcsError` in
`src/v2/historical-options-corpus/services/gcs-retry.ts`) covers the error
classes that actually drop contract observations in production.

## Why this check exists

The #267 fix wraps per-contract `readLines`/`writeMerged` in a bounded retry
that only retries errors classified as transient. If a meaningful share of
the *real* prod errors classified as permanent, the fix would fail-fast on
them and the nightly gaps would persist undetected. This script classifies
the real `builder.read.error` / `builder.write.error` log entries instead
of trusting unit-test strings.

## What it does

Read-only — queries prod Cloud Logging (`entries:list` REST API) for
`jsonPayload.component="time-series-builder"` error events in a bounded
window (default: last 14 days), runs each stored error string through the
deployed classifier, and reports the transient share. Permanent-classified
entries are printed (deduped) for classifier triage and the full result is
written to `.devin/tmp/options-data-267-io-errors.json`.

PASS requires ≥90% of real errors to classify as transient, a complete
(untruncated) log read, and at least one error entry in the window.

## Run it

```powershell
cd functions
$env:GCLOUD_PROJECT='alpha-vantage-proxy-api'

npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json `
  scripts/verify/options-data-267-contract-io-retry.ts
```

### Flags

| Flag | Default | Meaning |
|---|---|---|
| `--since ISO` | 14 days ago | log window start |
| `--until ISO` | now | log window end |
| `--limit N` | 25000 | max error entries read; hitting it FAILs (truncation) |

### Requirements

- `GCLOUD_PROJECT=alpha-vantage-proxy-api` (refuses otherwise)
- ADC with `logging.read` on the project (`gcloud auth application-default login`)
- On this host, `NODE_OPTIONS='--require C:\Users\bob\.config\node\ipv4-only.cjs'`
  (IPv6 egress workaround)

## First prod runs (2026-11-26)

The initial 5k-entry sample found a real gap the unit tests missed: prod
log entries truncate the node-fetch wrapper at `failed, reason: ` — the
underlying socket/DNS/TLS reason never reaches the log. The full 14-day
read (13,422 entries) surfaced two more prod-only shapes: raw Google LB/5xx
HTML error pages (28 entries) and io wrappers whose reason is missing
entirely (`Read failed for <path>: `, 12 entries). All three are transport
failures and now classify transient. The only real permanent entry in the
whole window is one `Invalid Credentials` read — correctly not retried.
After the classifier updates the transient share is ~99.99%.
