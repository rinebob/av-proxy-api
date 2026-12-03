/**
 * requireAdminSecret — the single ops-surface guard (Task #306).
 *
 * Contract: every x-admin-secret trigger converges on this helper.
 * Wrong/missing secret → 401 {ok:false}; correct → pass-through.
 * Specs stub the SecretParam seam directly (secret.value()).
 */
import type { Request, Response } from 'express';
import type { SecretParam } from 'firebase-functions/params';

import { requireAdminSecret } from '../../../src/v2/common/http-admin';

function mockRes() {
  const res: { statusCode?: number; body?: any; headers: Record<string, string> } = { headers: {} };
  return {
    resObj: res,
    status(code: number) { res.statusCode = code; return this; },
    json(body: any) { res.body = body; return this; },
    setHeader(name: string, value: string) { res.headers[name] = value; return this; },
  } as unknown as Response & { resObj: { statusCode?: number; body?: any; headers: Record<string, string> } };
}

const makeReq = (secret?: string) =>
  ({ headers: secret === undefined ? {} : { 'x-admin-secret': secret } }) as unknown as Request;

const makeSecret = (value: string) => ({ value: () => value }) as SecretParam;

describe('requireAdminSecret', () => {
  it('correct secret → true, no response written', () => {
    const res = mockRes();
    expect(requireAdminSecret(makeReq('s3cret'), res, makeSecret('s3cret'))).toBe(true);
    expect(res.resObj.statusCode).toBeUndefined();
  });

  it.each([
    ['missing header', undefined],
    ['wrong secret', 'nope'],
    ['empty string', ''],
    ['whitespace only', '   '],
  ])('%s → 401 {ok:false}', (_label, provided) => {
    const res = mockRes();
    expect(requireAdminSecret(makeReq(provided), res, makeSecret('s3cret'))).toBe(false);
    expect(res.resObj.statusCode).toBe(401);
    expect(res.resObj.body).toEqual({ ok: false, error: 'Unauthorized' });
    expect(res.resObj.headers['WWW-Authenticate']).toBe('x-admin-secret');
  });

  it('unconfigured secret (empty value) → 401 even when header matches empty', () => {
    const res = mockRes();
    expect(requireAdminSecret(makeReq('s3cret'), res, makeSecret(''))).toBe(false);
    expect(res.resObj.statusCode).toBe(401);
  });

  it('surrounding whitespace on both sides still matches', () => {
    const res = mockRes();
    expect(requireAdminSecret(makeReq('  s3cret  '), res, makeSecret(' s3cret '))).toBe(true);
  });
});
