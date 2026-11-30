# Task #282 — As-traded series reconstructor (verify guide)

`shared/options/as-traded-price.utils.ts` provides `buildAsTradedSeries` —
reconstructs as-traded underlying prices (same scale as option strikes) from
split-adjusted `sa-time-series` bars: `asTraded = adjusted × cumulative sc`
for splits strictly after the bar's date. Convention pinned against prod:
TQQQ `sc=2` on 2022-01-13 (2:1 split), pre-split adjusted 38.17 → as-traded
76.34. Multiply, not divide.

## Scripts

### `historical-options-282-as-traded.ts`

Reads the **real prod** TQQQ `sa-time-series` 2022 shard, runs
`buildAsTradedSeries` on the actual stored bars, and asserts the
reconstruction around the 2022-01-13 2:1 split. **Read-only** — one
Firestore doc read. Not in run-all (needs `GCLOUD_PROJECT` + ADC).

```bash
cd functions
GCLOUD_PROJECT=alpha-vantage-proxy-api npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/historical-options-282-as-traded.ts
```

Prerequisite: `npm run copy-shared` after any `shared/` change.

**Checks:**

- 2022 shard read (≥200 bars)
- 2022-01-13 bar carries `sc=2` in prod
- 2022-01-12 reconstructs to ~76.34 (adjusted 38.17 × 2)
- Split-day bar keeps post-split scale (its own `sc` excluded)
- 2022-01-14 post-split bar unchanged

**Pass:** all `PASS:` lines, exit 0.
**Fail:** any `FAIL:` — check ADC (`gcloud auth application-default login`),
`GCLOUD_PROJECT=alpha-vantage-proxy-api`, and whether prod data drifted.
