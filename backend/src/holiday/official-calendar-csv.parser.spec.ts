import {
  CalendarParseError,
  parseOfficialCalendarCsv,
} from './official-calendar-csv.parser';
import { buildSyntheticCalendarCsv } from './testing/synthetic-calendar';

describe('parseOfficialCalendarCsv', () => {
  it('解析完整年度（含 BOM、CRLF、20260101 格式）', () => {
    const csv = buildSyntheticCalendarCsv(2026, {
      bom: true,
      holidays: { '2026-01-01': '開國紀念日' },
    });
    const r = parseOfficialCalendarCsv(Buffer.from(csv, 'utf-8'));
    expect(r.year).toBe(2026);
    expect(r.dayCount).toBe(365);
    expect(r.isComplete).toBe(true);
    expect(r.coverageStart).toBe('2026-01-01');
    expect(r.coverageEnd).toBe('2026-12-31');
    expect(r.days[0]).toEqual({
      date: '2026-01-01',
      isHoliday: true,
      note: '開國紀念日',
    });
  });

  it('閏年需 366 天才算完整', () => {
    const r = parseOfficialCalendarCsv(buildSyntheticCalendarCsv(2028));
    expect(r.dayCount).toBe(366);
    expect(r.isComplete).toBe(true);
  });

  it('缺少任何一天即為不完整', () => {
    const r = parseOfficialCalendarCsv(
      buildSyntheticCalendarCsv(2027, { omit: ['2027-12-31', '2027-06-01'] }),
    );
    expect(r.isComplete).toBe(false);
    expect(r.missingDateCount).toBe(2);
    expect(r.coverageEnd).toBe('2027-12-30');
  });

  it('接受 2026/1/2 與 2026-01-02 日期格式', () => {
    const csv = '西元日期,是否放假\n2026/1/2,0\n2026-01-05,0\n';
    const r = parseOfficialCalendarCsv(csv);
    expect(r.days.map((d) => d.date)).toEqual(['2026-01-02', '2026-01-05']);
  });

  it('Big5 編碼檔案可解碼', () => {
    // 「西元日期,是否放假」的 Big5 位元組（以 Python codecs 產生）
    const header = Buffer.from('a6e8a4b8a4e9b4c12cac4fa75fa9f1b0b2', 'hex');
    const body = Buffer.from('\r\n20260102,0\r\n', 'ascii');
    const r = parseOfficialCalendarCsv(Buffer.concat([header, body]));
    expect(r.days).toHaveLength(1);
  });

  it.each([
    ['缺少必要欄位', '日期,放假\n20260101,2\n', /找不到必要欄位/],
    ['是否放假代碼不合法', '西元日期,是否放假\n20260101,1\n', /只接受 0/],
    ['不存在的日期', '西元日期,是否放假\n20260230,0\n', /不存在的日期/],
    ['日期重複', '西元日期,是否放假\n20260101,2\n20260101,2\n', /重複/],
    ['星期與日期不符', '西元日期,星期,是否放假\n20260101,五,2\n', /應為星期四/],
    ['跨年度', '西元日期,是否放假\n20261231,0\n20270101,2\n', /單一年度/],
    ['空檔案', '', /空的/],
  ])('%s → 拒絕', (_name, csv, message) => {
    expect(() => parseOfficialCalendarCsv(csv)).toThrow(CalendarParseError);
    expect(() => parseOfficialCalendarCsv(csv)).toThrow(message);
  });
});
