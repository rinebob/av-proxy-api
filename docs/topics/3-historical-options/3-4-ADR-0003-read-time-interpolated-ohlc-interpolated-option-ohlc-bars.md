**Topic:** Interpolated Option OHLC Bars  
**Topic Slug:** interpolated-option-ohlc-bars  
**Issue:** #4  
**Topic Parent:** #3  
**Domain:** HISTORICAL-OPTIONS  
**Type:** ADR  
**Status:** Accepted  
**Created:** 2026-11-04  
**Last Updated:** 2026-11-04  

# ADR 0003: Compute Interpolated OHLC at Request Time (Supersedes ADR 0001)

**Status:** Accepted — supersedes ADR 0001  
**Date:** 2026-11-04  
**Decision makers:** Savant API engineering

Interpolated O/H/L are computed inside `partnerHistoricalOptionsContractV2` at request time, not stored in the JSONL files. ADR 0001 (2026-07-23) specified enriching the corpus at rest: a one-time Cloud Tasks pass rewriting ~300k–500k JSONL files with `io`/`ih`/`il` aliases, plus inline interpolation in the builder and append paths. Since then the partner API proved to be the only consumer path needing OHLC — so baked-in fields buy nothing, while a mass rewrite buys an entire operational phase (queue, admin trigger, pilot, verification, staleness on parameter changes). Computing at read eliminates all of it: ~500 BSM evals and a handful of year-shard Firestore reads per request are cheap, the disclaimer becomes unconditional, and upgrading `r`/`q` later is a config change rather than a re-backfill.

## Consequences

- Per-observation `open`/`high`/`low` are present only when BSM ran — absence signals "not interpolable" rather than fabricating flat candles.
- `ohlcMethod`, `ohlcDisclaimer`, and `contractLength` are unconditional envelope fields.
- Split-adjusted `sa-time-series` prices are reconstructed to as-traded terms per observation date (cumulative `sc` products), keeping `S` and `K` in the same scale across splits.
- If a raw-GCS consumer ever needs OHLC, the stored-field enrichment can still be added later — the decision is additive, not irreversible.
- ADR 0001's edge-case and parameter decisions (intrinsic at `T≤0`, clamp ≥0, `r=0.04`, per-symbol `q`, 2-decimal strings, mark-as-close) carry forward unchanged.
