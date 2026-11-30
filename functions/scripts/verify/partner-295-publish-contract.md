# Task #295 — partner-symbol-added publish contract (verify guide)

`SymbolAddedPayloadV1` was extended for partner symbol onboarding (Topic #274):
`status: 'ready' | 'failed'`, `failureReason` (required on `failed`), pass-through
`source`, and `availableIntervals` must be empty on `failed` / non-empty on `ready`.
Shared gained `TrackedSymbolV2._source` + `TRACKED_SYMBOL_V2_FIELDS.SOURCE`.

## Script

### `partner-295-publish-contract.ts` — SHARED/BE contract verification

**Read-only** — no writes, no credentials, no network. Exercises the compiled
`@shared` package and the real `symbol-added.schema` module (the same module
`publishSymbolAddedBatch` calls on every publish).

```bash
cd functions
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json \
  scripts/verify/partner-295-publish-contract.ts
```

No flags or arguments.

**Checks:**
1. `TRACKED_SYMBOL_V2_FIELDS.SOURCE === '_source'` on the compiled package.
2. A `TrackedSymbolV2` carrying `_source` assembles + survives JSON round-trip.
3. `SYMBOL_ADDED_FAILURE_REASONS` = `SYMBOL_NOT_FOUND, UNSUPPORTED_TYPE, AMBIGUOUS_MATCH, BACKFILL_FAILED`.
4. Validator: ready accepts (with `source` pass-through), ready+empty intervals throws, ready+`failureReason` throws; each `failed` reason validates with empty intervals; `failed` without reason throws; `failed` with populated intervals throws.

**Pass:** every line prints `PASS:` and the run ends with `=== All verification checks passed ===`.
**Fail:** prints `FAIL: {description}` and exits 1 — fix the contract or the script expectation and re-run.

## Ops note

Prerequisite: `npm run copy-shared` (compiles `shared/` → `functions/lib/shared`)
so the `@shared` import resolves to fresh output.
