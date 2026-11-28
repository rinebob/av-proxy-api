# Verify: consumer IV metrics endpoint (`getIvMetricsV2`, Task #180)

Production smoke for the Firebase-authed consumer sibling of
`partnerIvMetricsV2`. **Read-only** — no Firestore/GCS writes; it reads an
existing `symbol-metrics` day entry and asserts the endpoint echoes it.

## What it checks

1. Preflight — symbol tracked; a stored `days` entry found to echo.
2. Unauthenticated GET → **401** (Firebase middleware).
3. POST → **405**.
4. OPTIONS → CORS headers present (`withCors`).
5. Range read → **200**, ascending rows, stored `iv30` echoed exactly.
6. `metrics=iv30` → row keys filtered to `date`+`iv30`.
7. Malformed `from` → **400 BAD_REQUEST**.
8. Untracked symbol → **404 NOT_FOUND**.
9. **Signature check:** `optionsEnabled=false` symbol → **200** (consumer
   surface has no `OPTIONS_NOT_ENABLED` gate — empty rows carry the signal).

## Running

```powershell
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json `
  scripts/verify/options-data-180-consumer-iv-metrics.ts QQQ
```

### Env

| Var | Purpose | Default |
|---|---|---|
| `GET_IV_METRICS_ENDPOINT` | Endpoint URL | `https://getivmetricsv2-lsluydmucq-uc.a.run.app` |
| `GET_IV_METRICS_ID_TOKEN` | Firebase ID token — skips auto-mint | (unset → auto-mint) |
| `FIREBASE_SERVICE_ACCOUNT_ID` | Signing SA for `createCustomToken` | `maintenance-bot@alpha-vantage-proxy-api.iam.gserviceaccount.com` |
| `FIREBASE_WEB_API_KEY` | Identity-toolkit web API key | read from `src/environments/secrets.ts` |

## Firebase ID token — auto-mint (no creds needed)

`GET_IV_METRICS_ID_TOKEN` wins if set. Otherwise the script mints one:

1. `admin.auth().createCustomToken(uid)` — signed via iamcredentials
   `signBlob` on `FIREBASE_SERVICE_ACCOUNT_ID`. Requires the caller's
   gcloud identity to hold `roles/iam.serviceAccountTokenCreator` on that
   SA (`maintenance-bot` is the ops SA; project operators already hold it).
2. `POST identitytoolkit …/accounts:signInWithCustomToken?key=<web-api-key>`
   → real Firebase `idToken`. The web API key is a public client key —
   read from `src/environments/secrets.ts`, overridable via
   `FIREBASE_WEB_API_KEY`.
3. The minted auth user (`iv-metrics-verify-*`) is deleted after the
   checks run.

Anonymous `accounts:signUp` was tried and rejected — anonymous auth is
disabled on the project (`ADMIN_ONLY_OPERATION`).

If auto-mint fails (e.g. no `tokenCreator` grant), the unauth checks
(401/405/CORS) still run and the auth'd checks skip cleanly — or supply
`GET_IV_METRICS_ID_TOKEN` from any signed-in app session.

## Pass / fail shapes

- `PASS: …` per check; `FAIL: …` exits non-zero on the first failure.
- `SKIP: …` for data-dependent checks (no disabled symbol, all
  untracked-candidates taken) or a missing token.

## Failure modes worth knowing

- **401 with a token** — token expired or wrong project; re-mint.
- **FAIL on check 9 with 403** — regression: the partner
  `OPTIONS_NOT_ENABLED` gate leaked into the consumer surface.
- **Preflight `SKIP`** — transport failure only; not a contract failure.
