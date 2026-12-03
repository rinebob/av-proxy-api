/**
 * Shared query-side logic for the IV metrics read endpoints (Topic #158):
 * `partnerIvMetricsV2` (#172, service-account OIDC) and `getIvMetricsV2`
 * (#180, internal-surface Firebase auth). Both serve the same year-sharded
 * `symbol-metrics/{SYMBOL}/years/{YYYY}` `days` entries — one source of
 * truth for param parsing and row assembly so the surfaces never diverge.
 */
import type { Request, Response } from 'express';

import {
  SYMBOL_METRIC_FIELDS,
  type IvMetricsRow,
  type SymbolMetricField,
  type SymbolMetricsYearDoc,
} from '@shared/options';

import { parseOptionalDate, SYMBOL_PATTERN, toFirstString } from '../../common/request.utils';
import { sendPartnerError } from '../../utils/partner-envelope.utils';

export const IV_METRICS_MAX_YEAR_SPAN = 10;
export const IV_METRICS_MAX_RESPONSE_BYTES = 10 * 1024 * 1024; // sibling parity (well under for ~3.6k rows)

export type IvMetricsQueryError = 'invalid-range' | 'span-exceeded' | 'invalid-metrics';

export interface IvMetricsQuery {
  symbol: string;
  from: string;
  to: string;
  metrics: SymbolMetricField[];
}

/** Parse + validate `?symbol=&from=&to=&metrics=` into a normalized query.
 *  Returns a discriminated error so each surface maps it to its own
 *  status/message without duplicating the parse. */
export function parseIvMetricsQuery(query: Request['query']):
  | { ok: true; query: IvMetricsQuery }
  | { ok: false; reason: IvMetricsQueryError } {
  const symbol = toFirstString(query.symbol).toUpperCase();
  const from = parseOptionalDate(query.from);
  const to = parseOptionalDate(query.to);
  if (!symbol || !SYMBOL_PATTERN.test(symbol) || !from || !to || from > to) {
    return { ok: false, reason: 'invalid-range' };
  }
  if (Number(to.slice(0, 4)) - Number(from.slice(0, 4)) + 1 > IV_METRICS_MAX_YEAR_SPAN) {
    return { ok: false, reason: 'span-exceeded' };
  }
  const metrics = parseIvMetricsParam(query.metrics);
  if (!metrics) {
    return { ok: false, reason: 'invalid-metrics' };
  }
  return { ok: true, query: { symbol, from, to, metrics } };
}

/** Whitelist-parse `metrics=` — unknown names ignored (lenient forward
 *  compat: new metric fields added later don't break older clients).
 *  Absent param → all fields; all-unknown → null (hard 400 at the surface). */
export function parseIvMetricsParam(value: unknown): SymbolMetricField[] | null {
  const raw = toFirstString(value);
  if (!raw) return [...SYMBOL_METRIC_FIELDS];
  const known = new Set<string>(SYMBOL_METRIC_FIELDS);
  const fields = raw.split(',').map((f) => f.trim()).filter((f) => known.has(f)) as SymbolMetricField[];
  return fields.length > 0 ? fields : null;
}

/** Assemble `{ date, ...requestedFields }` rows from year docs, ascending.
 *  Rows exist only for stored `days` entries — absent dates emit no row
 *  (never zeroed); corrupt entries (null/non-object) are skipped. */
export function assembleIvMetricsRows(
  yearDocs: Array<SymbolMetricsYearDoc | null>,
  from: string,
  to: string,
  metrics: SymbolMetricField[],
): IvMetricsRow[] {
  const rows: IvMetricsRow[] = [];
  for (const yearDoc of yearDocs) {
    if (!yearDoc?.days) continue;
    for (const [date, entry] of Object.entries(yearDoc.days)) {
      if (date < from || date > to) continue;
      if (typeof entry !== 'object' || entry === null) continue;
      const row: IvMetricsRow = { date };
      const out = row as Record<string, unknown>;
      for (const field of metrics) {
        const v = entry[field];
        if (v !== undefined) out[field] = v;
      }
      rows.push(row);
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return rows;
}

/** Shared error envelope across both IV metrics surfaces — delegates to the canonical partner emitter. */
export function sendIvMetricsError(
  res: Response,
  status: number,
  code: string,
  message: string,
  now: () => Date,
): void {
  sendPartnerError(res, status, code, message, now);
}
