/**
 * Core of the partnerAddTrackedSymbolV2 endpoint (Task #297, Thread #275).
 *
 * Resolves the tracked-symbol doc-state matrix IN ORDER — a doc whose
 * `_onboardingStatus` is `pending`/`onboarding_failed` is recreated
 * (delete + create minimal doc) because onboarding failed or never
 * completed; the status check MUST precede `_isActive` or failed docs
 * (which are also inactive) would take the REACTIVATED path and never
 * retry onboarding.
 *
 * `price_data_ready` deliberately returns ALREADY_TRACKED — the overview
 * retry task is in-flight and will publish; recreating would orphan it.
 *
 * The minimal doc carries NO AV fields — the absence of `type` is the
 * onSymbolAdded trigger's search-if-unhydrated signal.
 *
 * The whole matrix runs inside a single Firestore transaction: a bare
 * get→set could resurrect a skeletal doc (active, no symbol/status fields,
 * no trigger re-fire) if it landed between a racing caller's delete and
 * create — such a zombie would answer ALREADY_TRACKED forever while never
 * being onboarded. Transactional read+write turns that race into an
 * abort-and-retry instead.
 *
 * Concurrent create races resolve via the transaction's create-on-existing
 * failure (code 6 ALREADY_EXISTS / 9 FAILED_PRECONDITION at commit): the
 * loser still gets ACCEPTED — the winner's doc + trigger already exist.
 */
import { Timestamp } from 'firebase-admin/firestore';

import { FirestoreCollection } from '@shared/firestore';
import {
  TRACKED_SYMBOL_V2_FIELDS as F,
  TrackedSymbolOnboardingStatus,
} from '@shared/alpha-vantage';

import type { CollectionLike, DocRefLike, DocSnapshotLike } from '../common/firestore/firestore-like';
import { withOptionsFlagDefaults } from '../symbol-flags/utils/options-flag-defaults';

/** ≥1 alphanumeric keeps '.', '..' (illegal Firestore ids) and '---' out. */
export const SYMBOL_PATTERN = /^(?=.*[A-Z0-9])[A-Z0-9.\-]{1,20}$/i;
export const MAX_SOURCE_LENGTH = 128;

const GRPC_ALREADY_EXISTS = 6;
const GRPC_FAILED_PRECONDITION = 9;

export type AddTrackedSymbolStatus = 'ACCEPTED' | 'ALREADY_TRACKED' | 'REACTIVATED';
export type AddTrackedSymbolErrorCode = 'INVALID_SYMBOL' | 'INVALID_SOURCE';

export interface AddTrackedSymbolRequest {
  symbol?: unknown;
  source?: unknown;
}

export interface AddTrackedSymbolCoreResult {
  httpStatus: number;
  body:
    | { ok: true; symbol: string; status: AddTrackedSymbolStatus; timestamp: string }
    | { ok: false; error: string; code: AddTrackedSymbolErrorCode; timestamp: string };
}

/** Doc ref with the atomic create the matrix requires (Admin SDK parity). */
interface CreatableDocRef extends DocRefLike {
  create(data: unknown): Promise<unknown>;
}

interface CreatableCollection extends CollectionLike {
  doc(id: string): CreatableDocRef;
}

/** Transactional view of the doc — Admin SDK `Transaction` satisfies this. */
export interface AddTrackedSymbolTx {
  get(ref: CreatableDocRef): Promise<DocSnapshotLike>;
  create(ref: CreatableDocRef, data: unknown): unknown;
  set(ref: CreatableDocRef, data: unknown, opts?: { merge?: boolean }): unknown;
  delete(ref: CreatableDocRef): unknown;
}

export interface AddTrackedSymbolDeps {
  db: {
    collection(path: string): CreatableCollection;
    runTransaction<T>(fn: (tx: AddTrackedSymbolTx) => Promise<T>): Promise<T>;
  };
  logger: { info(m: string, meta?: unknown): void; warn(m: string, meta?: unknown): void };
}

function badRequest(code: AddTrackedSymbolErrorCode, error: string): AddTrackedSymbolCoreResult {
  return { httpStatus: 400, body: { ok: false, error, code, timestamp: new Date().toISOString() } };
}

function ok(status: AddTrackedSymbolStatus, symbol: string): AddTrackedSymbolCoreResult {
  return { httpStatus: status === 'ACCEPTED' ? 202 : 200, body: { ok: true, symbol, status, timestamp: new Date().toISOString() } };
}

function isCreateConflict(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  return code === GRPC_ALREADY_EXISTS || code === GRPC_FAILED_PRECONDITION;
}

/**
 * Runs the doc-state matrix for one symbol. See file header for the
 * ordering pin and the transaction rationale.
 */
export async function addTrackedSymbolCore(
  req: AddTrackedSymbolRequest,
  deps: AddTrackedSymbolDeps,
): Promise<AddTrackedSymbolCoreResult> {
  const rawSymbol = typeof req.symbol === 'string' ? req.symbol.trim() : '';
  if (!SYMBOL_PATTERN.test(rawSymbol)) {
    return badRequest('INVALID_SYMBOL', 'symbol is required and must match /^[A-Z0-9.-]{1,20}$/i with at least one alphanumeric');
  }
  const symbol = rawSymbol.toUpperCase();

  const trimmedSource = typeof req.source === 'string' ? req.source.trim() : undefined;
  if (req.source !== undefined && (typeof req.source !== 'string' || trimmedSource!.length > MAX_SOURCE_LENGTH)) {
    return badRequest('INVALID_SOURCE', `source must be a string of at most ${MAX_SOURCE_LENGTH} characters`);
  }
  const source = trimmedSource || undefined;

  const minimalDoc = (): Record<string, unknown> => {
    const now = Timestamp.now();
    const base: Record<string, unknown> = {
      [F.SYMBOL]: symbol,
      [F.IS_ACTIVE]: true,
      [F.CREATED_AT]: now,
      [F.LAST_UPDATED]: now,
    };
    if (source !== undefined) base[F.SOURCE] = source;
    // Fresh doc — no existing flags to preserve; defaults apply.
    return withOptionsFlagDefaults(base, undefined);
  };

  const docRef = deps.db.collection(FirestoreCollection.TRACKED_SYMBOLS).doc(symbol);

  try {
    return await deps.db.runTransaction(async (tx): Promise<AddTrackedSymbolCoreResult> => {
      const snap = await tx.get(docRef);
      if (snap.exists) {
        const data = (snap.data() ?? {}) as Record<string, unknown>;
        const onboardingStatus = data[F.ONBOARDING_STATUS];
        if (
          onboardingStatus === TrackedSymbolOnboardingStatus.PENDING ||
          onboardingStatus === TrackedSymbolOnboardingStatus.ONBOARDING_FAILED
        ) {
          tx.delete(docRef);
          tx.create(docRef, minimalDoc());
          return ok('ACCEPTED', symbol);
        }
        if (data[F.IS_ACTIVE] === true) {
          return ok('ALREADY_TRACKED', symbol);
        }
        // New enrollment = new attribution when the caller supplies one.
        const reactivate: Record<string, unknown> = { [F.IS_ACTIVE]: true, [F.LAST_UPDATED]: Timestamp.now() };
        if (source !== undefined) reactivate[F.SOURCE] = source;
        tx.set(docRef, reactivate, { merge: true });
        return ok('REACTIVATED', symbol);
      }
      tx.create(docRef, minimalDoc());
      return ok('ACCEPTED', symbol);
    });
  } catch (e) {
    if (isCreateConflict(e)) {
      // Concurrent create race (new-add or recreate): the winner's doc +
      // trigger already exist — exactly one doc results.
      deps.logger.info(`[addTrackedSymbol] create race for ${symbol} — accepting`);
      return ok('ACCEPTED', symbol);
    }
    throw e;
  }
}
