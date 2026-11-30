/**
 * Verification: shared/options black-scholes.utils (Task #281, Topic #3).
 *
 * Confirms the COMPILED @shared/options barrel exposes the BSM-Merton util
 * and that it produces correct prices outside jest — this is the artifact
 * cloud functions actually import at runtime (functions/lib/shared). Pure
 * computation: read-only, no prod dependencies.
 *
 * Usage:
 *   cd functions
 *   npx ts-node -r tsconfig-paths/register -P scripts/tsconfig.json scripts/verify/historical-options-281-bsm-pricing.ts
 */
import {
  blackScholesMerton,
  normalCdf,
} from '@shared/options';

let failures = 0;

function check(desc: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${desc}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

const ATM = {
  underlyingPrice: 100,
  strike: 100,
  timeToExpiryYears: 1,
  riskFreeRate: 0.05,
  dividendYield: 0,
  impliedVolatility: 0.2,
};

const call = blackScholesMerton({ ...ATM, optionType: 'call' });
const put = blackScholesMerton({ ...ATM, optionType: 'put' });
check('ATM call ≈ 10.45 (textbook BSM value)', Math.abs(call - 10.45) < 0.01, `call=${call}`);
check('ATM put ≈ 5.57 (put-call parity consistent)', Math.abs(put - 5.57) < 0.01, `put=${put}`);

const withDiv = blackScholesMerton({ ...ATM, dividendYield: 0.03, optionType: 'call' });
check('dividend yield lowers call price (Merton extension)', withDiv < call, `q=0.03 call=${withDiv}`);

const intrinsic = blackScholesMerton({ ...ATM, underlyingPrice: 110, timeToExpiryYears: 0, optionType: 'call' });
check('T=0 → intrinsic value', intrinsic === 10, `intrinsic=${intrinsic}`);

const deepOtm = blackScholesMerton({
  ...ATM, underlyingPrice: 50, strike: 150, timeToExpiryYears: 0.1, impliedVolatility: 0.3, optionType: 'call',
});
check('deep-OTM result is finite and non-negative', Number.isFinite(deepOtm) && deepOtm >= 0, `price=${deepOtm}`);

check('normalCdf(0) ≈ 0.5', Math.abs(normalCdf(0) - 0.5) < 1e-7, `N(0)=${normalCdf(0)}`);

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log('\nAll checks passed.');
