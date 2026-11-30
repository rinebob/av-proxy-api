# Task #281 — BSM-Merton pricing util (verify guide)

`shared/options/black-scholes.utils.ts` provides `blackScholesMerton` and
`normalCdf` — the math behind read-time interpolated option OHLC (Topic #3).
This script confirms the **compiled** `@shared/options` barrel (what cloud
functions import at runtime) exposes the util and produces correct prices
outside jest.

## Scripts

### `historical-options-281-bsm-pricing.ts`

Pure computation — exercises the compiled shared artifact directly.
**Read-only**, no prod dependencies, safe in run-all.

```bash
cd functions
npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/historical-options-281-bsm-pricing.ts
```

Prerequisite: `npm run copy-shared` after any `shared/` change so the
compiled barrel is current.

**Checks:**

- ATM textbook values — call ≈ 10.45, put ≈ 5.57 (S=K=100, T=1, r=0.05,
  σ=0.2, q=0)
- Dividend yield lowers call price (Merton extension, q=0.03)
- `T<=0` returns intrinsic value
- Deep-OTM result is finite and non-negative
- `normalCdf(0) ≈ 0.5`

**Pass:** all checks print `PASS:` and the script exits 0.
**Fail:** any `FAIL:` line; exit code 1 — check the printed value and
whether `copy-shared` ran after the last `shared/` edit.
