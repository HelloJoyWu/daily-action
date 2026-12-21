import {
  addDays,
  isValidIsoDate,
  isWeekend,
  taiwanToday,
  yearsBetween,
} from './taiwan-date';

describe('taiwanToday', () => {
  it('UTC 10/23 15:59 = 台灣 10/23 23:59', () => {
    expect(taiwanToday(new Date('2026-10-23T15:59:59Z'))).toBe('2026-10-23');
  });

  it('UTC 10/23 16:00 = 台灣 10/24 00:00（跨日）', () => {
    expect(taiwanToday(new Date('2026-10-23T16:00:00Z'))).toBe('2026-10-24');
  });

  it('UTC 12/31 16:00 = 台灣隔年 1/1', () => {
    expect(taiwanToday(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01');
  });
});

describe('日期工具', () => {
  it.each([
    ['2026-02-28', true],
    ['2026-02-29', false],
    ['2028-02-29', true],
    ['2026-13-01', false],
    ['2026-1-01', false],
    ['20260101', false],
  ])('isValidIsoDate(%s) = %s', (v, expected) => {
    expect(isValidIsoDate(v)).toBe(expected);
  });

  it('addDays 跨月跨年', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('isWeekend', () => {
    expect(isWeekend('2026-10-24')).toBe(true); // 六
    expect(isWeekend('2026-10-25')).toBe(true); // 日
    expect(isWeekend('2026-10-23')).toBe(false); // 五
  });

  it('yearsBetween', () => {
    expect(yearsBetween('2026-12-20', '2028-01-05')).toEqual([
      2026, 2027, 2028,
    ]);
  });
});
