import { HolidayDataIncompleteError } from '../common/app-error';
import { computeAutoSchedule, YearCalendar } from './auto-schedule';

const calendars = (byYear: Record<number, string[]>) => (year: number) =>
  byYear[year]
    ? ({
        versionId: `v${year}`,
        holidays: new Set(byYear[year]),
      } satisfies YearCalendar)
    : null;

describe('computeAutoSchedule', () => {
  it('含起始日，跳過週末與官方假日', async () => {
    // 10/26（一）補假；10/24、10/25 為週末
    const r = await computeAutoSchedule(
      '2026-10-23',
      3,
      calendars({ 2026: ['2026-10-26'] }),
    );
    expect(r).toEqual({
      dates: ['2026-10-23', '2026-10-27', '2026-10-28'],
      calendarVersions: [{ year: 2026, versionId: 'v2026' }],
    });
  });

  it('補班週六（官方未標放假）仍排除', async () => {
    const r = await computeAutoSchedule(
      '2026-10-24',
      1,
      calendars({ 2026: [] }),
    );
    expect(r.dates).toEqual(['2026-10-26']);
  });

  it('跨年時列出走訪過的年度', async () => {
    const r = await computeAutoSchedule(
      '2026-12-31',
      2,
      calendars({ 2026: [], 2027: ['2027-01-01'] }),
    );
    expect(r.dates).toEqual(['2026-12-31', '2027-01-04']);
    expect(r.calendarVersions.map((v) => v.year)).toEqual([2026, 2027]);
  });

  it('在年底剛好排滿時，不要求下一年度的資料', async () => {
    const r = await computeAutoSchedule(
      '2026-12-31',
      1,
      calendars({ 2026: [] }),
    );
    expect(r.dates).toEqual(['2026-12-31']);
  });

  it('PO-12：下一年度缺資料時整體拒絕', async () => {
    const p = computeAutoSchedule('2026-12-31', 2, calendars({ 2026: [] }));
    await expect(p).rejects.toBeInstanceOf(HolidayDataIncompleteError);
    await expect(p).rejects.toMatchObject({ missingYears: [2027] });
  });

  it('LIMIT-02：走訪到 9999-12-31 仍不足時拒絕', async () => {
    // 9999-12-31 為週五
    await expect(
      computeAutoSchedule('9999-12-31', 1, calendars({ 9999: [] })),
    ).resolves.toMatchObject({ dates: ['9999-12-31'] });
    await expect(
      computeAutoSchedule('9999-12-31', 2, calendars({ 9999: [] })),
    ).rejects.toMatchObject({ code: 'SCHEDULE_RANGE_EXCEEDED' });
  });
});
