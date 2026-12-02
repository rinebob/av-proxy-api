import type { Response } from 'express';
import { requireOptionsEnabled, type OptionsEnabledGateDeps } from '../../../src/v2/partner/partner-handler-base';

const FIXED_NOW = new Date('2026-11-29T00:00:00.000Z');

interface MockResponse {
  status: jest.Mock;
  json: jest.Mock;
}

function mockResponse(): MockResponse {
  const res: MockResponse = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function buildDeps(overrides: Partial<OptionsEnabledGateDeps> = {}): OptionsEnabledGateDeps {
  return {
    readTrackedSymbolDoc: jest.fn().mockResolvedValue({ optionsEnabled: true }),
    now: () => FIXED_NOW,
    ...overrides,
  };
}

describe('requireOptionsEnabled', () => {
  it('returns true without writing a response when the symbol is options-enabled', async () => {
    const res = mockResponse();
    const deps = buildDeps();
    const allowed = await requireOptionsEnabled('QQQ', res as unknown as Response, deps);
    expect(allowed).toBe(true);
    expect(res.status).not.toHaveBeenCalled();
    expect(deps.readTrackedSymbolDoc).toHaveBeenCalledWith('QQQ');
  });

  it('uppercases the symbol before the tracked-symbol read', async () => {
    const res = mockResponse();
    const deps = buildDeps();
    await requireOptionsEnabled('qqq', res as unknown as Response, deps);
    expect(deps.readTrackedSymbolDoc).toHaveBeenCalledWith('QQQ');
  });

  it('emits 404 NOT_FOUND when the symbol is untracked', async () => {
    const res = mockResponse();
    const allowed = await requireOptionsEnabled(
      'XYZ',
      res as unknown as Response,
      buildDeps({ readTrackedSymbolDoc: jest.fn().mockResolvedValue(undefined) }),
    );
    expect(allowed).toBe(false);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      ok: false,
      code: 'NOT_FOUND',
      timestamp: FIXED_NOW.toISOString(),
    }));
  });

  it('emits 403 OPTIONS_NOT_ENABLED when the tracked doc lacks the flag', async () => {
    const res = mockResponse();
    const allowed = await requireOptionsEnabled(
      'QQQ',
      res as unknown as Response,
      buildDeps({ readTrackedSymbolDoc: jest.fn().mockResolvedValue({ optionsEnabled: false }) }),
    );
    expect(allowed).toBe(false);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      ok: false,
      code: 'OPTIONS_NOT_ENABLED',
    }));
  });
});
