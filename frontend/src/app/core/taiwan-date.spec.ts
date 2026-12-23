import {
  addDays,
  addMonths,
  daysOfMonth,
  initialMonth,
  isValidDate,
  isWeekend,
  listDates,
  taiwanToday,
  weekdayLabel,
} from './taiwan-date';

describe('taiwan-date', () => {
  it('以台灣日期跨日，不看電腦時區', () => {
    expect(taiwanToday(new Date('2026-12-22T15:59:59Z'))).toBe('2026-12-22');
    expect(taiwanToday(new Date('2026-12-22T16:00:00Z'))).toBe('2026-12-23');
  });

  it('月份運算', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(daysOfMonth('2028-02')).toHaveLength(29);
    expect(daysOfMonth('2026-12').at(-1)).toBe('2026-12-31');
    expect(isWeekend('2026-12-26')).toBe(true);
    expect(isWeekend('2026-12-25')).toBe(false);
  });

  it('M1-QA-001：月份不超出 1000-01～9999-12', () => {
    expect(addMonths('9999-11', 1)).toBe('9999-12');
    expect(addMonths('9999-12', 1)).toBe('9999-12');
    expect(addMonths('9999-12', -1)).toBe('9999-11');
    expect(addMonths('1000-02', -1)).toBe('1000-01');
    expect(addMonths('1000-01', -1)).toBe('1000-01');
    expect(addMonths('1000-01', 1)).toBe('1000-02');
  });

  it('initialMonth', () => {
    const today = '2026-12-22';
    expect(initialMonth(['2027-02-01', '2026-11-01'], today)).toBe('2027-02');
    expect(initialMonth(['2026-10-01', '2026-11-01'], today)).toBe('2026-11');
    expect(initialMonth([], today)).toBe('2026-12');
  });

  it('listDates：跨年加年份，太多時省略', () => {
    expect(listDates(['2026-12-31', '2027-01-04'], '2026-12-22')).toBe('12/31、2027/1/4');
    expect(listDates(['2026-12-01', '2026-12-02', '2026-12-03'], '2026-12-22', 2)).toBe(
      '12/1、12/2 等 3 天',
    );
  });

  it('addDays 跨月跨年', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('isValidDate', () => {
    expect(isValidDate('2028-02-29')).toBe(true);
    for (const v of ['2026-02-29', '2026-1-1', '', '12026-01-01', '0999-01-01', '2026-13-01']) {
      expect(isValidDate(v)).toBe(false);
    }
  });

  it('星期', () => {
    expect(weekdayLabel('2026-12-22')).toBe('週二');
    expect(weekdayLabel('2026-12-27')).toBe('週日');
  });
});
