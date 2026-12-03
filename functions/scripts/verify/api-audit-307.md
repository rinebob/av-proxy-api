# Task #307 — Partner migration to SA-only auth: verification guide

Task: [#307](https://github.com/rinebob/av-proxy-api/issues/307) (BE: Partner migration — 17 endpoints to SA-only)
Topic: #290 API Audit and Remediation / Thread #291 Auth Surface Remediation

## Scripts

### `api-audit-307-partner-migration.ts`

Hits every migrated partner endpoint on **prod** and asserts the SA-only auth
shell: no token → 401 `UNAUTHENTICATED`; forged Firebase-issuer JWT → 403
`FORBIDDEN`; forged Google-issuer JWT → 401 `UNAUTHENTICATED`; and **no**
`Access-Control-Allow-Origin` header on any of the three.

**Command:**

```bash
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-307-partner-migration.ts
```

(or via `npx ts:scripts scripts/verify/api-audit-307-partner-migration.ts`)

**Flags/args:** none.

**Pass:** every line `PASS:`; footer `ALL CHECKS PASSED — 17 endpoints x 11 assertions`.

**Fail:** `FAIL:` lines name the endpoint and the actual status/code; exit 1.
A 500 on the OIDC check means `EXPECTED_GOOGLE_AUDIENCE` /
`ALLOWED_SERVICE_ACCOUNT_EMAILS` didn't resolve — specifically the signal that
`partnerDataReadyPublishV2`'s secrets are not mounted (AC #2).

**Setup/teardown:** none. All checks are rejected inside the auth gate; nothing
is written. Requires network access to `*.a.run.app`.

**Note — pre-deploy:** this script verifies *deployed* code. Run it after the
#307 commits land on prod (auto-deploy), not before.

### Positive-path (allowlisted SA) — post-deploy manual step

The real OIDC happy path needs a token for an allowlisted service account,
which can't be forged in a script. Per
`.devin/workflows/deploy-partner-endpoint.md`, impersonate the RS publisher SA
and call a read endpoint (e.g. `partnerListTrackedSymbolsV2`) expecting 200.
This is recorded in the UAT doc rather than asserted here.
