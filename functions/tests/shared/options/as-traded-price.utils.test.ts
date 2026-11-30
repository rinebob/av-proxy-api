/**
 * Tests for shared/options as-traded-price.utils (Task #282).
 *
 * Verifies split-adjusted → as-traded reconstruction so S and K share a
 * scale on contracts spanning splits. Convention pinned against prod TQQQ
 * data: sa-time-series holds sc=2 on 2022-01-13 (2:1 split) with pre-split
 * adjusted close 38.17 (2022-01-12) — as-traded = adjusted × cumulative sc.
 */
import {
  buildAsTradedSeries,
  type UnderlyingBar,
} from '@shared/options/as-traded-price.utils';

const bar = (date: string, c: number, sc = 1): UnderlyingBar => ({
  date,
  open: c,
  high: c,
  low: c,
  close: c,
  splitCoefficient: sc,
});

describe('buildAsTradedSeries', () => {
  it('returns identity values when no splits exist', () => {
    const map = buildAsTradedSeries([bar('2022-01-12', 38.17), bar('2022-01-13', 35.4)]);
    expect(map.get('2022-01-12')).toEqual({ o: 38.17, h: 38.17, l: 38.17, c: 38.17 });
    expect(map.get('2022-01-13')!.c).toBe(35.4);
  });

  it('multiplies pre-split bars by the split coefficient (prod TQQQ 2:1 pin)', () => {
    // Prod sa-time-series TQQQ: 2022-01-13 sc=2 (2:1 split), 2022-01-12 c=38.17
    // adjusted → as-traded 76.34; split-day bar keeps post-split scale.
    const map = buildAsTradedSeries([
      bar('2022-01-12', 38.17),
      bar('2022-01-13', 35.4, 2),
      bar('2022-01-14', 35.935),
    ]);
    expect(map.get('2022-01-12')!.c).toBeCloseTo(76.34, 5);
    expect(map.get('2022-01-13')!.c).toBe(35.4);
    expect(map.get('2022-01-14')!.c).toBe(35.935);
  });

  it('applies the cumulative product across multiple splits', () => {
    // Splits on 01-15 (sc=2) and 01-20 (sc=0.5, reverse): bars before the
    // first split see 2*0.5=1; bars between see 0.5; bars after see 1.
    const map = buildAsTradedSeries([
      bar('2022-01-10', 10),
      bar('2022-01-15', 20, 2),
      bar('2022-01-18', 30),
      bar('2022-01-20', 60, 0.5),
      bar('2022-01-21', 60),
    ]);
    expect(map.get('2022-01-10')!.c).toBeCloseTo(10, 5);   // ×2 ×0.5
    expect(map.get('2022-01-15')!.c).toBeCloseTo(10, 5);   // ×0.5
    expect(map.get('2022-01-18')!.c).toBeCloseTo(15, 5);   // ×0.5
    expect(map.get('2022-01-20')!.c).toBe(60);             // own sc excluded
    expect(map.get('2022-01-21')!.c).toBe(60);
  });

  it('treats absent/1/undefined splitCoefficient as no-op and handles unsorted input', () => {
    const map = buildAsTradedSeries([
      { date: '2022-01-14', open: 1, high: 2, low: 0.5, close: 1.5 },
      bar('2022-01-12', 10),
      bar('2022-01-13', 20, 4),
    ]);
    expect(map.get('2022-01-12')!.c).toBeCloseTo(40, 5);
    expect(map.get('2022-01-13')!.c).toBe(20);
    expect(map.get('2022-01-14')).toEqual({ o: 1, h: 2, l: 0.5, c: 1.5 });
  });

  it('treats malformed sc (0, negative, NaN) as 1', () => {
    for (const bad of [0, -2, NaN]) {
      const map = buildAsTradedSeries([bar('2022-01-12', 10), bar('2022-01-13', 20, bad)]);
      expect(map.get('2022-01-12')!.c).toBe(10);
      expect(map.get('2022-01-13')!.c).toBe(20);
    }
  });

  it('scales o/h/l/c independently (not just close)', () => {
    const map = buildAsTradedSeries([
      { date: '2022-01-12', open: 10, high: 12, low: 9, close: 11 },
      bar('2022-01-13', 5, 2),
    ]);
    expect(map.get('2022-01-12')).toEqual({ o: 20, h: 24, l: 18, c: 22 });
  });
});
