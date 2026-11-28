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
| `GET_IV_METRICS_ID_TOKEN` | Firebase ID token — enables checks 5–9 | (unset → auth'd checks skip) |

## Minting a Firebase ID token

Any valid Firebase ID token for the project works — easiest paths:

- **From an app session:** sign into the consumer app, read
  `getIdToken()` from the Firebase SDK, export it:
  `$env:GET_IV_METRICS_ID_TOKEN = "<token>"`.
- **Via REST (test user):**
  `POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=<web-api-key>`
  with `{email,password,returnSecureToken:true}` → `idToken` in the response.
- Tokens expire (~1h) — re-mint on a 401.

Without a token the script still verifies the unauth path (401/405/CORS)
and exits cleanly after the SKIP note.

## Pass / fail shapes

- `PASS: …` per check; `FAIL: …` exits non-zero on the first failure.
- `SKIP: …` for data-dependent checks (no disabled symbol, all
  untracked-candidates taken) or a missing token.

## Failure modes worth knowing

- **401 with a token** — token expired or wrong project; re-mint.
- **FAIL on check 9 with 403** — regression: the partner
  `OPTIONS_NOT_ENABLED` gate leaked into the consumer surface.
- **Preflight `SKIP`** — transport failure only; not a contract failure.
