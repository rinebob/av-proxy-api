import type { Request, Response } from 'express';
import type { GetIvMetricsDependencies } from '../../../src/v2/common/functions/get-iv-metrics';
import { getIvMetricsHandler } from '../../../src/v2/common/functions/get-iv-metrics';
import type { SymbolMetricsYearDoc } from '@shared/options';
import type { TimestampLike } from '@shared/firestore/timestamp';

const STUB_TS: TimestampLike = { seconds: 0, nanoseconds: 0 };

const FIXED_NOW = new Date('2026-09-27T00:00:00.000Z');

interface MockResponse {
  status: jest.Mock;
  json: jest.Mock;
  headersSent: boolean;
}

function mockResponse(): MockResponse {
  const res: MockResponse = { status: jest.fn(), json: jest.fn(), headersSent: false };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function createRequest(overrides: { method?: string; query?: Record<string, string | undefined> } = {}) {
  return { method: 'GET', headers: {}, query: { symbol: 'QQQ', from: '2024-01-02', to: '2024-01-08' }, ...overrides };
}

const TRACKED = { optionsEnabled: true };

function buildDeps(overrides: Partial<GetIvMetricsDependencies> = {}): GetIvMetricsDependencies {
  return {
    authenticateRequest: jest.fn().mockResolvedValue({ uid: 'user-1' }),
    readTrackedSymbolDoc: jest.fn().mockResolvedValue(TRACKED),
    readYear: jest.fn().mockResolvedValue(null),
    now: () => FIXED_NOW,
    ...overrides,
  };
}

const YEAR_2023: SymbolMetricsYearDoc = {
  symbol: 'QQQ', year: 2023,
  days: { '2023-12-29': { iv30: 0.2, iv30Method: 'interpolated', iv30Contracts: 100 } },
  updatedAt: STUB_TS,
};
const YEAR_2024: SymbolMetricsYearDoc = {
  symbol: 'QQQ', year: 2024,
  days: {
    '2024-01-05': { iv30: 0.1612, iv30Method: 'interpolated', iv30Contracts: 498 },
    '2024-01-04': { iv30: 0.17, iv30Method: 'nearest', iv30Contracts: 400 },
    '2024-01-03': { iv30: 0.18, iv30Method: 'interpolated', iv30Contracts: 410 },
    '2024-01-02': null as unknown as SymbolMetricsYearDoc['days'][string], // corrupt-entry guard
  },
  updatedAt: STUB_TS,
};

describe('getIvMetricsHandler', () => {
  it('returns 405 for non-GET', async () => {
    const res = mockResponse();
    await getIvMetricsHandler(createRequest({ method: 'POST' }) as unknown as Request, res as unknown as Response, buildDeps());
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it('returns early when Firebase auth rejects — no reads performed', async () => {
    const res = mockResponse();
    const readTrackedSymbolDoc = jest.fn();
    const readYear = jest.fn();
    const deps = buildDeps({
      authenticateRequest: jest.fn().mockResolvedValue(null), // middleware already wrote 401
      readTrackedSymbolDoc,
      readYear,
    });
    await getIvMetricsHandler(createRequest() as unknown as Request, res as unknown as Response, deps);
    expect(readTrackedSymbolDoc).not.toHaveBeenCalled();
    expect(readYear).not.toHaveBeenCalled();
  });

  it('returns 400 for a missing/malformed symbol or range', async () => {
    for (const query of [
      { from: '2024-01-02', to: '2024-01-08' },
      { symbol: 'QQQ' },
      { symbol: 'QQQ', from: 'bad', to: '2024-01-08' },
      { symbol: 'QQQ', from: '2024-01-08', to: '2024-01-02' },
    ]) {
      const res = mockResponse();
      await getIvMetricsHandler(createRequest({ query }) as unknown as Request, res as unknown as Response, buildDeps());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].code).toBe('BAD_REQUEST');
    }
  });

  it('returns 400 when the range spans more than 10 years', async () => {
    const res = mockResponse();
    const req = createRequest({ query: { symbol: 'QQQ', from: '2010-01-01', to: '2024-01-08' } });
    await getIvMetricsHandler(req as unknown as Request, res as unknown as Response, buildDeps());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].code).toBe('BAD_REQUEST');
  });

  it('returns 400 when metrics= contains only unknown fields', async () => {
    const res = mockResponse();
    const req = createRequest({ query: { symbol: 'QQQ', from: '2024-01-02', to: '2024-01-08', metrics: 'bogus1,bogus2' } });
    await getIvMetricsHandler(req as unknown as Request, res as unknown as Response, buildDeps());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].code).toBe('BAD_REQUEST');
  });

  it('returns 404 for an untracked symbol', async () => {
    const res = mockResponse();
    const deps = buildDeps({ readTrackedSymbolDoc: jest.fn().mockResolvedValue(undefined) });
    await getIvMetricsHandler(createRequest() as unknown as Request, res as unknown as Response, deps);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json.mock.calls[0][0].code).toBe('NOT_FOUND');
  });

  it('does NOT gate on optionsEnabled — a tracked disabled symbol still returns rows', async () => {
    const res = mockResponse();
    const deps = buildDeps({
      readTrackedSymbolDoc: jest.fn().mockResolvedValue({ optionsEnabled: false }),
      readYear: jest.fn().mockResolvedValue(YEAR_2024),
    });
    const req = createRequest({ query: { symbol: 'QQQ', from: '2024-01-04', to: '2024-01-05' } });
    await getIvMetricsHandler(req as unknown as Request, res as unknown as Response, deps);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].rows).toHaveLength(2);
  });

  it('returns ascending rows across a year boundary', async () => {
    const res = mockResponse();
    const readYear = jest.fn().mockImplementation(async (_s: string, y: string | number) =>
      Number(y) === 2023 ? YEAR_2023 : YEAR_2024);
    const deps = buildDeps({ readYear });
    const req = createRequest({ query: { symbol: 'QQQ', from: '2023-12-29', to: '2024-01-05' } });
    await getIvMetricsHandler(req as unknown as Request, res as unknown as Response, deps);

    expect(readYear).toHaveBeenCalledWith('QQQ', 2023);
    expect(readYear).toHaveBeenCalledWith('QQQ', 2024);
    expect(res.status).toHaveBeenCalledWith(200);
    const rows = res.json.mock.calls[0][0].rows;
    expect(rows.map((r: { date: string }) => r.date)).toEqual([
      '2023-12-29', '2024-01-03', '2024-01-04', '2024-01-05',
    ]);
  });

  it('filters to the requested metrics fields', async () => {
    const res = mockResponse();
    const deps = buildDeps({ readYear: jest.fn().mockResolvedValue(YEAR_2024) });
    const req = createRequest({ query: { symbol: 'QQQ', from: '2024-01-04', to: '2024-01-05', metrics: 'iv30' } });
    await getIvMetricsHandler(req as unknown as Request, res as unknown as Response, deps);

    const rows = res.json.mock.calls[0][0].rows;
    expect(rows).toEqual([
      { date: '2024-01-04', iv30: 0.17 },
      { date: '2024-01-05', iv30: 0.1612 },
    ]);
  });

  it('defaults to all metric fields when metrics= is absent', async () => {
    const res = mockResponse();
    const deps = buildDeps({ readYear: jest.fn().mockResolvedValue(YEAR_2024) });
    const req = createRequest({ query: { symbol: 'QQQ', from: '2024-01-05', to: '2024-01-05' } });
    await getIvMetricsHandler(req as unknown as Request, res as unknown as Response, deps);
    const body = res.json.mock.calls[0][0];
    expect(body.metrics.length).toBeGreaterThan(3);
    expect(body.rows[0].iv30Method).toBe('interpolated');
  });

  it('returns an empty rows array when the range has no data', async () => {
    const res = mockResponse();
    const deps = buildDeps({ readYear: jest.fn().mockResolvedValue(null) });
    await getIvMetricsHandler(createRequest() as unknown as Request, res as unknown as Response, deps);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].rows).toEqual([]);
  });

  it('returns 500 when the reader throws', async () => {
    const res = mockResponse();
    const deps = buildDeps({ readYear: jest.fn().mockRejectedValue(new Error('firestore down')) });
    await getIvMetricsHandler(createRequest() as unknown as Request, res as unknown as Response, deps);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json.mock.calls[0][0].code).toBe('INTERNAL_ERROR');
  });
});
