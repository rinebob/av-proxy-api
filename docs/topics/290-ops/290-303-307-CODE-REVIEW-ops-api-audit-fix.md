**Topic:** API Audit and Remediation  
**Topic Slug:** api-audit-fix  
**Thread:** Auth Surface Remediation  
**Thread Slug:** auth-surface-remediation  
**Issue:** #303  
**Thread Parent:** #291  
**Topic Parent:** #290  
**Task:** #307  
**Domain:** OPS  
**Type:** CODE-REVIEW  
**Status:** Approved  
**Created:** 2026-12-02  
**Last Updated:** 2026-12-02  

# Code Review — Task #307: Partner migration to authenticateServiceAccount

## Summary

Three axes ran in parallel (Standards, Spec, Thermo-nuclear) plus the full Jest suite and a live pre-deploy run of the new verify script. The change migrates all 17 non-TI partner HTTPS endpoints from `authenticateRequestEither` (dual Firebase/OIDC) to `authenticateServiceAccount` (SA-only OIDC): 10 DI-based handlers re-typed (`authenticateRequest: typeof authenticateServiceAccount`, `('serviceAccountEmail' in authResult)` post-checks removed), 6 direct-call files de-CORS'd (`withCors` wrapper + OPTIONS-204 branches + `handleOptionsRequest`/`setCorsHeaders` removed), `partnerDataReadyPublishV2` gained `functionOptions.secrets` (fixing a previously-dead OIDC path) and dropped `INTERNAL_PUBLISHER_AUDIT_EMAIL` (`sa.serviceAccountEmail` is guaranteed populated). The partner error envelope was consolidated into a new leaf module `partner-envelope.utils.ts` — `auth.ts` aliases it, `partner-handler-base.ts` keeps its enum-typed wrapper delegating — resolving the #305 review deferral. Redundant `hasExpectedGoogleAudience` pre-checks removed from historical-options/iv-metrics/iv-rank (the helper is fail-closed internally). `partnerTechnicalIndicatorsV2` is intentionally untouched (dual-auth until #309); `authenticateRequestEither` retained (still called by TI + `health-metrics.function.ts` → #310).

**No CRITICAL or MAJOR findings on any axis.** Seven MINOR/NIT findings fixed during review; remaining items deferred with reason or flagged to owning sessions.

## Pass protocol

```text
First pass complete — Spec found 2 MINORs (TEST §61 spec-convention wording vs actual approach; run-all.ts registered the post-deploy script unconditionally) + 1 NIT (stale Firebase comment); Standards found 3 MINORs (envelope dedupe one hop short — sendIvMetricsError 3rd copy + backwards alias; authenticateRequest dep name now misleading; data-ready non-envelope 405/400/500 shapes) + 2 NITs; Thermo-nuclear found 2 MINORs (three "no work" tests under-asserted; verify script missing OPTIONS probe + OIDC body check) + 3 NITs (dep-name/alias wash, add-tracked-symbol shape drift)
Second pass complete — every finding dispositioned: 7 fixed (stale comment, run-all exclusion + README annotation, 3 no-work assertions, as-never cast, sendIvMetricsError delegates to leaf + backwards alias removed, data-ready envelopes normalized, verify script +OPTIONS/OIDC-body probes, TEST §61 wording corrected); deferred with reason (dep-name rename, remaining inline error literals, errorResponse factories); flagged to owning session (add-tracked-symbol shape nits); re-verified: 5 fix-path suites 71 tests green + full suite + tsc clean ×2 configs
Convergence: PASS — CRITICAL/MAJOR = 0, all MINORs fixed or explicitly deferred, all 4 ACs satisfied
```

## Findings by severity

### Critical
None.

### Major
None.

### Minor — fixed in this review

| Finding | Axis | Fix |
|---|---|---|
| `api-audit-307` registered unconditionally in `run-all.ts` — it hits deployed prod and must run post-deploy | Spec | Removed from run-all list with explanatory comment (matching the `api-audit-305-options-gate` exclusion convention); README row annotated "post-deploy smoke; not in run-all" |
| `sendIvMetricsError` was a third emitter copy; `iv-metrics-partner` aliased it (`const sendPartnerError = sendIvMetricsError`) — partner depending on a symbol-metrics service | Standards | `sendIvMetricsError` now delegates to `sendPartnerError` (still used by internal `get-iv-metrics`); `iv-metrics-partner` imports the leaf directly, alias removed |
| Three "performs no work" tests only asserted no response was written, not that no work ran | Thermo | Each now asserts the core dep (`listLatest`/`getGcs`) was not called |
| Verify script had no OPTIONS probe and didn't check the OIDC rejection body | Thermo | Added OPTIONS→405+no-ACAO probe per endpoint and OIDC `code === 'UNAUTHENTICATED'` assertion (8 → 11 checks per endpoint); docs updated |
| `data-ready.publish.function.ts` emitted non-envelope shapes (`message`/`details` fields, internals leak in 500) | Standards | 405/400/500 normalized to the canonical `{ok,error,code}` partner shape (`details` retained on 400; 500 no longer echoes `err.message`) |
| TEST §61 said "dual-auth cases flip to expect-403" — a Firebase principal is unrepresentable from the SA-typed dep | Spec | TEST doc wording corrected to describe the actual convention (delete/convert + helper-spec coverage) |

### Minor — deferred

| Finding | Why deferred |
|---|---|
| `authenticateRequest` dep name is now generic/misleading (typed `typeof authenticateServiceAccount`) | Both axes judged it a wash — the type pins the contract and renaming churns ~10 dep interfaces + spec `buildDeps` for cosmetic gain. Recommended as a follow-up rename when #309/#310 touch the remaining `either` callers. |
| `errorResponse` factories in contract-availability/options-delta-picks/partner-contract-catalog and scattered inline error literals across migrated files still hand-roll the envelope shape | Pre-existing drift, not introduced by this task; a uniform partner-envelope sweep is a good blueprint follow-up but out of #307's AC scope. |
| `Promise<any \| null>` on `validateToken` (carried over from #305) | Same as #305 deferral — consistent with legacy `either` typing; revisit when `either` is deleted (#310). |

### Flags — for other sessions/tasks

- `add-tracked-symbol-partner.ts` / `.core.ts` / `.test.ts` are **untracked files owned by a parallel in-flight session** that I migrated in place (they followed the old dual-auth pattern). Their ship should review my auth hunks inside their files. Two shape nits for them: (a) their 405/500 hand-roll the envelope and leak `e.message` in the catch (peers send `'Internal server error'`); (b) they pass `logger: console` rather than the `createLogger('[partner-…]')` convention.
- IMPL §3's `requireOptionsEnabled` call-site migration (per-handler `isOptionsEnabled`/`ALLOWED_SYMBOLS`/`isSymbolTracked`/`iv-rank-latest` swaps) is **not covered by #307's ACs and appears unassigned to any task** — needs blueprint triage.
- **Deploy risk (intended but irreversible-in-effect):** all 17 endpoints now hard-403 Firebase tokens and 405 OPTIONS. Any Firebase-token caller outside this repo's knowledge breaks at deploy time — coordinate the deploy; the verify script confirms the intended post-deploy contract. `partnerDataReadyPublishV2`'s OIDC path was previously unreachable — confirm the RS-side publisher can mint an OIDC token (covered by the impersonated-SA smoke in `api-audit-307.md`).

### Nits — accepted as-is
- `const sendPartnerAuthError = sendPartnerError;` in auth.ts — a wash per both axes; the alias name conveys domain ("auth errors") and renaming 6 call sites is cosmetic.
- Enum-typed wrapper in `partner-handler-base.ts` — *justified*, not needless: it narrows `code` to `HistoricalOptionsErrorCode`, keeping partner modules honest; auth.ts legitimately bypasses it (`UNAUTHENTICATED`/`FORBIDDEN` aren't enum members).
- Forged-JWT verify technique is mildly order-dependent on the helper's iss-short-circuit — acceptable; a reorder making Firebase→500 would correctly fail the check.

## AC traceability

| AC | Verdict |
|---|---|
| All migrated partner endpoints reject Firebase (403) + accept allowlisted OIDC SAs | **Met** — all 17 call `authenticateServiceAccount`; Firebase-iss → 403 pre-tokeninfo (helper spec + live verify script cover all 17); positive SA path = post-deploy impersonated smoke |
| `partnerDataReadyPublishV2` OIDC path works via `functionOptions` | **Met** — `secrets: [allowedServiceAccounts, expectedGoogleAudience]` mounted; previously-dead path now resolves |
| No `withCors` on partner endpoints; no ACAO on partner error responses | **Met** — 6 wrappers dropped, OPTIONS branches removed, all emitters CORS-free; OPTIONS→405 verified by script (TI excepted intentionally) |
| `authenticateRequestEither` deleted if unreferenced | **Met (conditional)** — still called by TI (#309) + `health-metrics.function.ts` (#310); retention correct per the AC's own condition |

## Test results

- Migrated specs: 3 Firebase-positive cases deleted, 3 converted to "gate returns null → handler performs no work" (now asserting the core dep wasn't called); `hasExpectedGoogleAudience` dep stubs removed where the dep was dropped.
- `tests/v2/utils/auth.test.ts` — 13 helper cases unchanged and green.
- Full suite: **1488/1488 green** (122 suites), re-run after review fixes.
- `tsc --noEmit` clean on `tsconfig.json` + `scripts/tsconfig.json`.
- `api-audit-307-partner-migration.ts` verified working via pre-deploy live run — correctly showed the old dual-auth responses (proving the script detects the intended contract) + retry hardened for transient `ETIMEDOUT`. Not in run-all — post-deploy only.

## Verdict

**PASS.** Task #307 may advance to QA. Deferred items: `authenticateRequest` dep rename, uniform-envelope sweep for `errorResponse` factories/inline literals, `requireOptionsEnabled` call-site assignment (blueprint triage), `Promise<any|null>` typing.

## UAT notes

Post-deploy: run `npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/api-audit-307-partner-migration.ts` — all 17 endpoints × 11 assertions green. Positive path: impersonated-SA call per `api-audit-307.md`.
