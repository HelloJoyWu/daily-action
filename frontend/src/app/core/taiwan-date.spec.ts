import { taiwanToday, weekdayLabel } from './taiwan-date';

describe('taiwan-date', () => {
  it('以台灣日期跨日，不看電腦時區', () => {
    expect(taiwanToday(new Date('2026-12-22T15:59:59Z'))).toBe('2026-12-22');
    expect(taiwanToday(new Date('2026-12-22T16:00:00Z'))).toBe('2026-12-23');
  });

  it('星期', () => {
    expect(weekdayLabel('2026-12-22')).toBe('週二');
    expect(weekdayLabel('2026-12-27')).toBe('週日');
  });
});
