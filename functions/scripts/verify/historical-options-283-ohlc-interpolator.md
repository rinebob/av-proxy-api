# Verify: #283 — OHLC interpolator + types (SHARED)

**Script:** `historical-options-283-ohlc-interpolator.ts`
**Run from:** `functions/`
**Environment:** none — pure computation through the compiled `@shared` barrel. No Firestore, GCS, or external APIs; read-only; registered in `run-all.ts`.

```bash
cd functions
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/historical-options-283-ohlc-interpolator.ts
```

## What it checks (18 assertions)

| Group | Checks |
|---|---|
| Call interpolation | `open`/`high`/`low` strings equal `toFixed(2)` of `BSM` at `S_open`/`S_high`/`S_low`; `high ≥ low` |
| Put interpolation | option-high at underlying-LOW (`BSM(S_low)`), option-low at `S_high`; `high ≥ low` still holds |
| Null discipline | iv missing/`0`/negative → `null`; date absent from series → `null`; empty series → `null` (no throw); malformed expiration → `null` |
| Intrinsic paths | `T=0` (expiration-day observation) → intrinsic; negative `T` (expiration precedes date) → intrinsic |
| Mark check | `interpolatorMarkCheck` returns `BSM(S_close)` (number) for the divergence warn-log; `null` on missing bar / degenerate iv |

## Passing result

```
18 passed, 0 failed
=== All verification checks passed ===
```

## Design notes verified

- **max/min candle:** option `high`/`low` are `max`/`min` of the BSM values at the underlying's high/low — identical to the positional map for calls, and produces a valid candle for puts (anti-monotone in S).
- **T convention:** `calendarDaysBetween(date, expiration) − 1` / 365 — the helper's inclusive count minus one gives exclusive DTE, so an expiration-day observation takes the intrinsic path.
- **`iv ≤ 0` declines to run** — interpolator returns `null` (no fabricated flat candle), matching the boundary drawn in IMPL §1 (`σ ≤ 0` is the caller's concern, not BSM's).
