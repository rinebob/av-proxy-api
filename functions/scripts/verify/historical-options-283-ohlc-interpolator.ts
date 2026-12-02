/**
 * Verification for Task #283 — SHARED: OHLC interpolator + types.
 *
 * Pure computed checks through the compiled `@shared` barrel — no Firestore,
 * GCS, or external APIs. Confirms:
 *   1. interpolateOhlc produces {open, high, low} price strings at the
 *      requested rounding, matching BSM at each underlying price point.
 *   2. Put candles stay valid (high >= low) — option-high at underlying-low.
 *   3. Null discipline — missing/degenerate iv, missing bar, bad expiration.
 *   4. Expiration-day + negative-T observations take the intrinsic path.
 *   5. interpolatorMarkCheck returns BSM(S_close) for divergence logging.
 *
 * Run from functions/:
 *   npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json \
 *     scripts/verify/historical-options-283-ohlc-interpolator.ts
 */

import {
  interpolateOhlc,
  interpolatorMarkCheck,
  buildAsTradedSeries,
  blackScholesMerton,
} from '@shared/options';
import type { InterpolationParams, OhlcObservation } from '@shared/options';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++;
    console.log(`PASS: ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const SERIES = buildAsTradedSeries([
  { date: '2024-01-02', open: 99, high: 101, low: 98, close: 100 },
  { date: '2024-01-03', open: 100, high: 105, low: 99, close: 104 },
]);

const CALL: InterpolationParams = {
  strike: 100,
  expiration: '2024-02-03',
  optionType: 'call',
  riskFreeRate: 0.05,
  dividendYield: 0,
  roundingDecimals: 2,
};

const OBS: OhlcObservation = { date: '2024-01-03', impliedVolatility: 0.2, mark: 6.1 };
const T = 31 / 365;
const bsm = (S: number, type: 'call' | 'put' = 'call') =>
  blackScholesMerton({
    underlyingPrice: S, strike: 100, timeToExpiryYears: T,
    riskFreeRate: 0.05, dividendYield: 0, impliedVolatility: 0.2, optionType: type,
  });

// 1. Call interpolation matches BSM per price point + valid candle.
const call = interpolateOhlc(OBS, SERIES, CALL);
check('call open = BSM(S_open) @2dp', call?.open === bsm(100).toFixed(2), call?.open);
check('call high = BSM(S_high) @2dp', call?.high === bsm(105).toFixed(2), call?.high);
check('call low = BSM(S_low) @2dp', call?.low === bsm(99).toFixed(2), call?.low);
check('call high >= low', Number(call!.high) >= Number(call!.low));

// 2. Put interpolation — high at underlying-low, still a valid candle.
const put = interpolateOhlc(OBS, SERIES, { ...CALL, optionType: 'put' });
check('put high = BSM(S_low) @2dp', put?.high === bsm(99, 'put').toFixed(2), put?.high);
check('put low = BSM(S_high) @2dp', put?.low === bsm(105, 'put').toFixed(2), put?.low);
check('put high >= low', Number(put!.high) >= Number(put!.low));

// 3. Null discipline.
check('iv missing → null', interpolateOhlc({ ...OBS, impliedVolatility: null }, SERIES, CALL) === null);
check('iv=0 → null', interpolateOhlc({ ...OBS, impliedVolatility: 0 }, SERIES, CALL) === null);
check('iv<0 → null', interpolateOhlc({ ...OBS, impliedVolatility: -0.2 }, SERIES, CALL) === null);
check('no bar for date → null', interpolateOhlc({ ...OBS, date: '2024-01-09' }, SERIES, CALL) === null);
check('empty series → null (no throw)', interpolateOhlc(OBS, new Map(), CALL) === null);
check('bad expiration → null', interpolateOhlc(OBS, SERIES, { ...CALL, expiration: 'nope' }) === null);

// 4. Intrinsic paths.
const expiry = interpolateOhlc(OBS, SERIES, { ...CALL, expiration: '2024-01-03' });
check('T=0 → intrinsic at S_high', expiry?.high === Math.max(105 - 100, 0).toFixed(2), expiry?.high);
const past = interpolateOhlc(OBS, SERIES, { ...CALL, expiration: '2024-01-01', optionType: 'put' });
check('negative T → put intrinsic at S_low', past?.high === Math.max(100 - 99, 0).toFixed(2), past?.high);

// 5. Mark check.
const model = interpolatorMarkCheck(SERIES, CALL, '2024-01-03', 0.2);
check('markCheck = BSM(S_close)', model !== null && Math.abs(model - bsm(104)) < 1e-9, model?.toFixed(4));
check('markCheck no bar → null', interpolatorMarkCheck(SERIES, CALL, '2024-01-09', 0.2) === null);
check('markCheck iv<=0 → null', interpolatorMarkCheck(SERIES, CALL, '2024-01-03', 0) === null);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('=== All verification checks passed ===');
