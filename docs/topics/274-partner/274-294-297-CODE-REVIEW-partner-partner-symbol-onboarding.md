**Topic:** Partner symbol onboarding  
**Topic Slug:** partner-symbol-onboarding  
**Thread:** Add-to-tracked partner endpoint  
**Thread Slug:** add-tracked-symbol-endpoint  
**Issue:** (review gate — see QA issue)  
**Thread Parent:** #275  
**Topic Parent:** #274  
**Task:** #297  
**Domain:** PARTNER  
**Type:** CODE-REVIEW  
**Status:** Complete  
**Created:** 2026-12-02  
**Last Updated:** 2026-12-02  

# Code Review — BE: partnerAddTrackedSymbolV2 endpoint (core + shell + export) (#297)

## Scope under review
- `functions/src/v2/partner/add-tracked-symbol.core.ts` (new) — doc-state matrix core
- `functions/src/v2/partner/add-tracked-symbol-partner.ts` (new) — onRequest shell
- `functions/tests/v2/partner/add-tracked-symbol.test.ts` (new — 39 tests)
- `functions/src/index.ts` — `partnerAddTrackedSymbolV2` export
- `functions/scripts/verify/partner-297-add-tracked-endpoint.{ts,md}` (new — 18 checks) + run-all + README rows

## Pass sequence
- **First pass** — three axes in parallel: Standards **PASS** (6 nits), Spec **MET** (every AC + IMPL §7 row + TEST-doc row), Thermo-nuclear **MAJOR** (2 majors + minors).
- **Fix round** — both majors addressed: matrix moved inside `runTransaction` (zombie-doc race eliminated); deploy-ordering constraint hardened in JSDoc + flagged here for the Phase-5 deploy task. Minors applied: alnum-required symbol regex (`.`, `..`, `---` rejected), source trimmed before length check, `_source` stamped on REACTIVATED when supplied, dead `Omit<>` typing collapsed, 405 body gained `timestamp`, test fakes record op ordering, named imports in verify script.
- **Second pass** — spec 39/39, verify 18 PASS, tsc clean, suite 1491/1492 (1 failure = foreign #305-session WIP in `contract-availability-partner.test.ts`, unrelated).
- **Convergence: PASS** — spec gap none; majors fixed and re-verified; residual nits recorded.

## Axis reports
### Standards — PASS
Shell mirrors `tracked-symbols-partner.ts` exactly (auth order, OPTIONS→204, 405, INTERNAL_ERROR catch); core follows the `set-options-enabled` seam (injected `{db, logger}`, validation-first, warn-not-fail); spec uses the established fake-doc pattern; verify script + guide + index wiring conventional. Nits recorded below.

### Spec — MET
All six ACs, all IMPL §7 rows, all TEST-doc rows MET with file+line evidence (30→39 assertions covering matrix rows, format rejects, race, unknown-field tolerance). Noted beyond-spec behaviors (all benign): recreate race also caught, trim-before-validate, `_isActive`≠true → REACTIVATED tolerance.

### Thermo-nuclear — MAJOR → resolved
| Finding | Severity | Disposition |
|---|---|---|
| "absence of `type` → search-if-unhydrated" contract not yet implemented in `onSymbolAdded` — deploying #297 alone mis-onboards equities as non-equity (no search, `ready` publish without hydration) | MAJOR | **Deploy-ordering constraint** — blueprint Phase-5 (#300) deploys #297+#298 together; JSDoc hardened; flagged on QA issue + ship notes. Not fixable inside this task's scope. |
| Non-atomic `get→set` REACTIVATED path (+ delete+create recreate) could resurrect a skeletal zombie doc → permanent `ALREADY_TRACKED` without onboarding or trigger | MAJOR | **FIXED** — whole matrix now runs in `db.runTransaction`; racing writes abort-and-retry instead of creating the zombie |
| Symbol regex accepted `.`, `..` (illegal Firestore ids → unhandled 500) and `---` | MINOR | **FIXED** — `^(?=.*[A-Z0-9])[A-Z0-9.-]{1,20}$/i` + spec cases |
| `source` length validated before trim; whitespace-only silently dropped | MINOR | **FIXED** — trim-then-validate; whitespace-only → absent |
| REACTIVATED kept stale `_source` | MINOR | **FIXED** — stamps supplied `source` (new enrollment = new attribution); preserves old when absent |
| `Omit<FirestoreLike,'collection'>` dead typing | NIT | **FIXED** — simplified to `{collection, runTransaction}` |
| 405 body missing `timestamp` | NIT | **FIXED** (also diverges from sibling — improvement, not regression) |
| Test fakes don't record op ordering; no `..`/whitespace/`_isActive`-absent cases | MINOR | **FIXED** — `ops[]` log asserts `delete`→`create` order; 9 new cases |

### Deviations from literal IMPL text (all reviewed + intentional)
- Symbol regex tightened with alnum lookahead (IMPL's bare pattern allowed illegal doc ids)
- REACTIVATED stamps `_source` when supplied (IMPL row lists only `_isActive`+`_lastUpdated`)
- Both create-conflict codes 6 and 9 accepted (tx commit surfaces FAILED_PRECONDITION on create-on-existing)

## Residual nits (non-blocking, recorded)
- `CreatableDocRef`/`CreatableCollection`/`AddTrackedSymbolTx` live locally — promote to `firestore-like.ts` if a second endpoint needs them
- `CreatableDocRef.create` on the non-tx ref is now dead surface (the tx handles all writes) — kept for future non-tx callers, harmless
- 500 echoes `e.message` verbatim (sibling convention; internal detail could leak — same accepted pattern)
- Suite at review time: 1491/1492 — the 1 failure (`contract-availability-partner` 403 spec) is foreign #305-session WIP, unrelated to this diff

## Verdict
**PASS** — gate cleared; task advances to QA. Deploy constraint: `partnerAddTrackedSymbolV2` must not reach prod before the #298 trigger lands (Phase-5 task #300 owns the combined deploy).
