/**
 * Shared helpers for operator-run admin HTTP functions (x-admin-secret guard
 * + symbol-list normalization). Every ops trigger gates through
 * requireAdminSecret — no private copies (Task #306).
 */
import { timingSafeEqual } from 'crypto';
import type { Request, Response } from 'express';
import type { SecretParam } from 'firebase-functions/params';

/**
 * Rejects with 401 and returns false unless x-admin-secret matches the secret
 * param. Comparison is length-gated + timing-safe so the shared guard doesn't
 * hand a remote caller a timing oracle on the secret.
 */
export function requireAdminSecret(req: Request, res: Response, secret: SecretParam): boolean {
  const expected = String(secret.value() || '').trim();
  const provided = String(req.headers['x-admin-secret'] || '').trim();
  const matches = !!expected && !!provided && expected.length === provided.length
    && timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
  if (!matches) {
    res.setHeader('WWW-Authenticate', 'x-admin-secret');
    res.status(401).json({ ok: false, error: 'Unauthorized' });
    return false;
  }
  return true;
}

/**
 * Normalizes a `symbols` body field (string[] or comma-separated string) to a
 * deduped uppercase list. Returns undefined when the field is absent — an
 * explicit empty result (`[]`) is preserved so callers can distinguish
 * "not provided" from "provided but empty".
 */
export function normalizeSymbolList(raw: unknown): string[] | undefined {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : undefined;
  return list
    ?.map((s) => String(s).trim().toUpperCase())
    .filter(Boolean)
    .filter((s, i, arr) => arr.indexOf(s) === i);
}
