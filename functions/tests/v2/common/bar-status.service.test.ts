import { nextTradingDay, prevTradingDay } from '../../../src/v2/common/bar-status/bar-status.service';

/**
 * Regression coverage for the holiday off-by-one in nextTradingDay /
 * prevTradingDay: the former toEtLocalDate path converted the UTC-midnight
 * candidate instant to ET, landing on the PREVIOUS calendar day — so the
 * holiday check evaluated the wrong date and never skipped the actual holiday.
 */
describe('nextTradingDay / prevTradingDay — NYSE holiday skips', () => {
  describe('nextTradingDay', () => {
    it.each<[string, string]>([
      // Christmas 2021: Sat 12-25, observed Fri 12-24 -> next is Mon 12-27
      ['2021-12-23', '2021-12-27'],
      // Juneteenth 2026: Fri 6-19 -> next is Mon 6-22
      ['2026-06-18', '2026-06-22'],
      // July 4th 2026: Sat, observed Fri 7-3 -> next is Mon 7-6
      ['2026-07-02', '2026-07-06'],
      // Thanksgiving 2026: Thu 11-26 -> next is Fri 11-27 (open, early close)
      ['2026-11-25', '2026-11-27'],
      ['2026-11-26', '2026-11-27'],
      // Good Friday 2026: Fri 4-3 (Easter Sun 4-5) -> next is Mon 4-6 —
      // pins the only COMPUTED (non-fixed-date) holiday in the calendar
      ['2026-04-02', '2026-04-06'],
      // MLK Day 2027: Mon 1-18 -> next is Tue 1-19
      ['2027-01-15', '2027-01-19'],
    ])('after %s returns %s', (input, expected) => {
      expect(nextTradingDay(input)).toBe(expected);
    });

    it('returns the plain next weekday when no holiday interferes', () => {
      expect(nextTradingDay('2026-12-02')).toBe('2026-12-03');
      expect(nextTradingDay('2026-12-04')).toBe('2026-12-07');
    });
  });

  describe('prevTradingDay', () => {
    it.each<[string, string]>([
      // Before Mon 12-27 2021 -> Fri 12-24 was closed (Christmas) -> Thu 12-23
      ['2021-12-27', '2021-12-23'],
      // Before Mon 6-22 2026 -> Fri 6-19 Juneteenth -> Thu 6-18
      ['2026-06-22', '2026-06-18'],
      // Before Fri 11-27 2026 -> Thu 11-26 Thanksgiving -> Wed 11-25
      ['2026-11-27', '2026-11-25'],
    ])('before %s returns %s', (input, expected) => {
      expect(prevTradingDay(input)).toBe(expected);
    });
  });
});
