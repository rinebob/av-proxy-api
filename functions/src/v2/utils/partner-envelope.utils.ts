import type { Response } from 'express';

/**
 * Canonical partner error emitter — `{ ok: false, error, code, timestamp }`.
 * Leaf module (type-only imports) so both auth.ts and partner modules can
 * use it without a dependency cycle. Emits no CORS headers — the partner
 * surface is server-to-server.
 */
export function sendPartnerError(
  res: Response,
  status: number,
  code: string,
  message: string,
  now: () => Date,
): void {
  res.status(status).json({
    ok: false,
    error: message,
    code,
    timestamp: now().toISOString(),
  });
}
