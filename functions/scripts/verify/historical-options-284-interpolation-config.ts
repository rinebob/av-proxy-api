/**
 * Verification for Task #284 — BE: Interpolation config + API type fields.
 *
 * Computed checks against the real modules (no Firestore/GCS/external):
 *   1. Config constants match the pinned values (r, q map, defaults,
 *      rounding, divergence threshold, retry count).
 *   2. resolveDividendYield — mapped vs default + mapped flag.
 *   3. TimeSeriesApiObservation accepts open/high/low strings and
 *      toApiObservation does not populate them (post-mapping attach seam).
 *
 * Run from functions/:
 *   npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json \
 *     scripts/verify/historical-options-284-interpolation-config.ts
 */

import {
  riskFreeRate,
  dividendYields,
  defaultDividendYield,
  roundingDecimals,
  markDivergenceWarnRatio,
  underlyingRetryAttempts,
  resolveDividendYield,
} from '../../src/v2/historical-options-corpus/services/ohlc-interpolation.config';
import { toApiObservation } from '../../src/v2/historical-options-corpus/services/time-series-contract.utils';
import type { TimeSeriesApiObservation } from '../../src/v2/historical-options-corpus/services/time-series-contract.utils';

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

// 1. Pinned constants.
check('riskFreeRate = 0.04', riskFreeRate === 0.04, String(riskFreeRate));
check('defaultDividendYield = 0', defaultDividendYield === 0, String(defaultDividendYield));
check('roundingDecimals = 2', roundingDecimals === 2, String(roundingDecimals));
check('markDivergenceWarnRatio = 0.10', markDivergenceWarnRatio === 0.1, String(markDivergenceWarnRatio));
check('underlyingRetryAttempts = 1', underlyingRetryAttempts === 1, String(underlyingRetryAttempts));
check('dividendYields.QQQ = 0.005', dividendYields.QQQ === 0.005, String(dividendYields.QQQ));
check('dividendYields.TQQQ = 0', dividendYields.TQQQ === 0, String(dividendYields.TQQQ));

// 2. resolveDividendYield mapping.
const qqq = resolveDividendYield('QQQ');
check('QQQ mapped → 0.005', qqq.mapped && qqq.dividendYield === 0.005, JSON.stringify(qqq));
const tqqq = resolveDividendYield('TQQQ');
check('TQQQ mapped → 0', tqqq.mapped && tqqq.dividendYield === 0, JSON.stringify(tqqq));
const aapl = resolveDividendYield('AAPL');
check('unmapped → default + mapped=false', !aapl.mapped && aapl.dividendYield === defaultDividendYield, JSON.stringify(aapl));

// 3. Observation type seam.
const obs: TimeSeriesApiObservation = { date: '2024-01-03', mark: '6.10' };
obs.open = '2.54';
obs.high = '6.01';
obs.low = '2.03';
check('open/high/low attach as strings', obs.open === '2.54' && obs.high === '6.01' && obs.low === '2.03');

const mapped = toApiObservation({ d: '2024-01-03', m: '6.10', iv: '0.20' } as never);
check('toApiObservation leaves interpolated fields absent',
  mapped.mark === '6.10' && mapped.open === undefined && mapped.high === undefined && mapped.low === undefined);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('=== All verification checks passed ===');
