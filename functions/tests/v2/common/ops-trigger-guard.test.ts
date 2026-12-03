/**
 * Ops-trigger guard conformance (Task #306).
 *
 * Every x-admin-secret trigger resolves its secret via defineSecret and
 * gates through requireAdminSecret — no private copies, no process.env
 * reads. defineSecret().value() resolves from process.env in the test
 * context, so setting the env var per suite exercises the real path.
 *
 * "Guard passes" is asserted by the NEXT downstream status (400/202/200) —
 * never by reaching into the helper.
 */
import type { Request, Response } from 'express';

jest.mock('firebase-admin/functions', () => ({
  getFunctions: () => ({
    taskQueue: (name: string) => ({ enqueue: async (payload: any) => ({ queue: name, payload }) }),
  }),
}));
jest.mock('../../../src/firebase-admin-init', () => ({
  admin: { firestore: () => ({}) },
  db: {},
  FieldValue: {},
}));
jest.mock('../../../src/v2/historical-options-corpus/services/pilot.service', () => ({
  DEFAULT_PILOT_MAX_TRADING_DATES: 20,
  DEFAULT_PILOT_START_DATE: '2019-01-01',
  createHistoricalOptionsPilotService: () => ({
    run: async () => ({ runId: 'r1', totalItems: 0, missingItems: 0, executed: false }),
  }),
}));
jest.mock('../../../src/v2/historical-options-corpus/services/corpus-coverage.service', () => ({
  createCorpusCoverageDeps: () => ({}),
  runCorpusCoverage: async () => ({ symbols: [] }),
}));
jest.mock('../../../src/v2/swing-set/handlers/swing-set-sweep.core', () => ({
  runSwingSetSweep: async () => ({ swept: 0 }),
}));
jest.mock('../../../src/v2/historical-options-corpus/services/time-series-builder.service', () => ({
  createTimeSeriesBuilderService: () => ({}),
}));
jest.mock('../../../src/v2/historical-options-corpus/services/options-enabled-gate', () => ({
  createOptionsEnabledChecker: () => async () => true,
  listOptionsEnabledSymbols: async () => [],
}));
jest.mock('../../../src/v2/historical-options-corpus/handlers/pick-materialize.task', () => ({
  OPTIONS_PICK_MATERIALIZE_TASK_QUEUE: 'optionsPickMaterialize',
}));
jest.mock('../../../src/v2/historical-options-corpus/handlers/ts-build.task', () => ({
  OPTIONS_TS_BUILD_TASK_QUEUE: 'optionsTsBuild',
}));
jest.mock('../../../src/v2/historical-options-corpus/services/trading-calendar.service', () => ({
  TradingCalendarService: class {},
}));

import { triggerFullBackfillJobs } from '../../../src/v2/alpha-vantage/data-refresher/av-full-backfill.http';
import { triggerHistoricalOptionsPilot } from '../../../src/v2/historical-options-corpus/handlers/trigger-historical-options-pilot.http';
import { triggerHistoricalOptionsTimeSeriesBuild } from '../../../src/v2/historical-options-corpus/handlers/trigger-historical-options-time-series-build.http';
import { triggerDeltaPickMaterialize } from '../../../src/v2/historical-options-corpus/handlers/trigger-delta-pick-materialize.http';
import { getHistoricalOptionsCorpusCoverage } from '../../../src/v2/historical-options-corpus/handlers/corpus-coverage.http';
import { backfillSwingSets } from '../../../src/v2/swing-set/handlers/backfill-swing-sets.http';

const SECRET_ENV: Record<string, string> = {
  triggerFullBackfillJobs: 'ARCHIVE_FULL_BACKFILL_ADMIN_SECRET',
  triggerHistoricalOptionsPilot: 'HISTORICAL_OPTIONS_PILOT_ADMIN_SECRET',
  triggerHistoricalOptionsTimeSeriesBuild: 'HISTORICAL_OPTIONS_TIME_SERIES_ADMIN_SECRET',
  triggerDeltaPickMaterialize: 'HISTORICAL_OPTIONS_PICK_MATERIALIZE_ADMIN_SECRET',
  getHistoricalOptionsCorpusCoverage: 'HISTORICAL_OPTIONS_COVERAGE_ADMIN_SECRET',
  backfillSwingSets: 'SWING_SET_ADMIN_SECRET',
};

const SECRET_VALUE = 'ops-secret-under-test';

beforeAll(() => {
  for (const envName of Object.values(SECRET_ENV)) {
    process.env[envName] = SECRET_VALUE;
  }
});

afterAll(() => {
  for (const envName of Object.values(SECRET_ENV)) {
    delete process.env[envName];
  }
});

function mockRes() {
  const captured: { statusCode?: number; body?: any } = {};
  const res = {
    status(code: number) { captured.statusCode = code; return res; },
    json(body: any) { captured.body = body; return res; },
    send(body?: any) { if (body !== undefined) captured.body = body; return res; },
    setHeader() { return res; },
    getHeader() { return undefined; },
    end() { return res; },
    get headersSent() { return captured.statusCode !== undefined; },
  };
  return { res: res as unknown as Response, captured };
}

const makeReq = (body: any, secret?: string) =>
  ({
    method: 'POST',
    headers: secret === undefined ? {} : { 'x-admin-secret': secret },
    body,
  }) as unknown as Request;

const invoke = (fn: any, req: Request, res: Response) => (fn as any)(req, res);

/**
 * Each adoption site's "guard passed" observable: the status the handler
 * emits on the first step AFTER the secret check, with a body that exits
 * before any real work (validation rejection, dry-run, or mocked dep).
 */
const SITES: Array<{
  name: string;
  fn: any;
  passBody: any;
  passStatus: number;
}> = [
  {
    name: 'triggerFullBackfillJobs',
    fn: triggerFullBackfillJobs,
    passBody: {},
    passStatus: 202, // enqueues D/W/M tasks via mocked taskQueue
  },
  {
    name: 'triggerHistoricalOptionsPilot',
    fn: triggerHistoricalOptionsPilot,
    passBody: { execute: true }, // execute+dryRun(default) → 400 before service
    passStatus: 400,
  },
  {
    name: 'triggerHistoricalOptionsTimeSeriesBuild',
    fn: triggerHistoricalOptionsTimeSeriesBuild,
    passBody: {}, // missing symbol → 400
    passStatus: 400,
  },
  {
    name: 'triggerDeltaPickMaterialize',
    fn: triggerDeltaPickMaterialize,
    passBody: {}, // missing symbol → 400
    passStatus: 400,
  },
  {
    name: 'getHistoricalOptionsCorpusCoverage',
    fn: getHistoricalOptionsCorpusCoverage,
    passBody: { symbols: [] }, // mocked coverage service → 200
    passStatus: 200,
  },
  {
    name: 'backfillSwingSets',
    fn: backfillSwingSets,
    passBody: { dryRun: true }, // mocked sweep → 200
    passStatus: 200,
  },
];

describe.each(SITES)('$name — x-admin-secret gate', ({ name, fn, passBody, passStatus }) => {
  it.each([
    ['missing', undefined],
    ['wrong', 'definitely-wrong'],
  ])('%s secret → 401 {ok:false}', async (_label, secret) => {
    const { res, captured } = mockRes();
    await invoke(fn, makeReq(passBody, secret), res);
    expect(captured.statusCode).toBe(401);
    expect(captured.body).toEqual({ ok: false, error: 'Unauthorized' });
  });

  it('correct secret → guard passes (downstream status)', async () => {
    const { res, captured } = mockRes();
    await invoke(fn, makeReq(passBody, SECRET_VALUE), res);
    expect(captured.statusCode).toBe(passStatus);
  });
});
