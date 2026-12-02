# Verification Guide: Task #305 — authenticateServiceAccount + requireOptionsEnabled helpers

## Scripts

### `api-audit-305-sa-auth-helper.ts`

Verifies the SA-only partner auth gate against real paths: the actual Google tokeninfo endpoint and real secret/config resolution (not mocked deps).

**Command:**
```bash
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-305-sa-auth-helper.ts
```

**What it checks:**
- **A — fail-closed audience:** with no `EXPECTED_GOOGLE_AUDIENCE` secret resolvable locally, the helper rejects `500 INTERNAL_ERROR` rather than silently skipping audience enforcement; emits no `ACAO` header
- **B — real tokeninfo rejection:** a garbage (non-Firebase) token sent through the real `oauth2.googleapis.com/tokeninfo` call rejects `401 UNAUTHENTICATED`
- **C — Firebase short-circuit:** a `securetoken.google.com`-issued JWT rejects `403 FORBIDDEN` without ever calling tokeninfo
- **D — real OIDC end-to-end (optional):** if `gcloud auth print-identity-token` is available, a real Google-issued token validates through real tokeninfo and is rejected `403 FORBIDDEN` on audience mismatch; skipped with a notice when gcloud/identity-token is unavailable

**Passing result:**
```
=== All verification checks passed ===
```

**Failing result:**
```
FAIL: <description>
=== N check(s) FAILED ===
```
(exit code 1)

**Setup notes:**
- No setup required — the script is read-only (one bogus token to Google tokeninfo).
- Check D auto-skips when `gcloud` cannot mint an identity token.

### `api-audit-305-options-gate.ts`

Verifies `requireOptionsEnabled` against the real prod `tracked_symbols` collection (read-only).

**Command:**
```bash
GCLOUD_PROJECT=alpha-vantage-proxy-api npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-305-options-gate.ts
```

**What it checks:**
- Discovers a live options-enabled symbol via the same `optionsEnabled == true` query the corpus pipelines use
- **A:** `requireOptionsEnabled(<live symbol>)` returns `true` and writes no error response
- **B:** a nonexistent symbol is rejected `404 NOT_FOUND` with the partner error envelope (`ok:false`, `code`, `timestamp`)

**Passing result:**
```
=== All verification checks passed ===
```

**Failing result:**
```
FAIL: <description>
=== N check(s) FAILED ===
```
(exit code 1); `FATAL:` + exception if ADC/Firestore is unreachable

**Setup notes:**
- Requires Application Default Credentials with Firestore read on `alpha-vantage-proxy-api` (`gcloud auth application-default login`).
- `GCLOUD_PROJECT=alpha-vantage-proxy-api` may be needed if ADC has no quota project.
- Read-only — writes nothing to Firestore.
