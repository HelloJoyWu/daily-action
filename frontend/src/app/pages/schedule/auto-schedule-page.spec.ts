import { SchedulePreview } from '../../core/api.service';
import { holidays, work } from '../../testing/fixtures';
import { PageDriver, freezeToday } from '../../testing/page-driver';

const PREVIEW = '/works/w1/schedule/preview';
const preview = (change: Partial<SchedulePreview> = {}): SchedulePreview => ({
  version: 2,
  startDate: '2026-12-23',
  estimatedDurationDays: 5,
  dates: ['2026-12-23', '2026-12-24', '2026-12-28', '2026-12-29', '2026-12-30'],
  retainedDates: ['2026-12-21', '2026-12-22'],
  cancelDates: [
    { date: '2026-12-26', source: 'MANUAL' },
    { date: '2026-12-31', source: 'AUTO' },
  ],
  calendarVersions: [{ year: 2026, versionId: 'v2026' }],
  ...change,
});

describe('AutoSchedulePage', () => {
  let d: PageDriver;

  const openWork = async (change = {}) => {
    await d.open('/works/w1/auto');
    await d.reply(
      'GET',
      '/works/w1',
      work('w1', { title: '修改 BOM', version: 2, startDate: '2026-12-23', ...change }),
    );
  };
  const open = async () => {
    await openWork();
    const req = await d.reply('POST', PREVIEW, preview());
    await d.reply('GET', '/holiday-calendar/holidays', holidays(2026));
    return req;
  };

  beforeEach(() => {
    freezeToday('2026-12-22');
    d = new PageDriver();
  });

  afterEach(() => {
    vi.useRealTimers();
    d.http.verify();
  });

  it('開啟就用工作的預估和開始日預覽，標出排入、保留、取消', async () => {
    const req = await open();
    expect(req.body).toEqual({
      version: 2,
      startDate: '2026-12-23',
      estimatedDurationDays: 5,
    });
    expect(d.cell('2026-12-23').textContent).toContain('排入');
    expect(d.cell('2026-12-21').textContent).toContain('保留');
    expect(d.cell('2026-12-26').textContent).toContain('取消（手動）');
    expect(d.text).toContain('排入 5 天');
    expect(d.text).toContain('其中 1 天是你手動加的');
    expect(d.text).toContain('儲存後共 7 天。原始預估仍是 5 天');
  });

  it.each([
    ['2026-12-01', '2026-12-22'],
    [null, '2026-12-22'],
    ['2027-01-04', '2027-01-04'],
  ])('開始日 %s 時從 %s 排起，不動到過去', async (startDate, expected) => {
    await openWork({ startDate });
    const req = d.http.expectOne((r) => r.url.endsWith('/preview'));
    expect(req.request.body).toMatchObject({ startDate: expected });
    d.drain();
  });

  it('確認後把預覽結果原樣送出，回到工作內容', async () => {
    await open();
    await d.click('確認並儲存');
    const req = await d.reply('PUT', '/works/w1/schedule', {});
    expect(req.body).toEqual({
      version: 2,
      mode: 'AUTO',
      startDate: '2026-12-23',
      estimatedDurationDays: 5,
      dates: preview().dates.map((date) => ({ date })),
      calendarVersions: preview().calendarVersions,
    });
    expect(d.url).toBe('/works/w1');
    d.drain();
  });

  it('改條件後必須重新預覽才能儲存', async () => {
    await open();
    await d.type('#days', '2');
    expect(d.button('確認並儲存').disabled).toBe(true);
    expect(d.text).toContain('請重新預覽');
    expect(d.el.querySelectorAll('.cell.on')).toHaveLength(0);
    await d.click('重新預覽');
    const req = await d.reply('POST', PREVIEW, preview({ estimatedDurationDays: 2 }));
    expect(req.body).toMatchObject({ estimatedDurationDays: 2 });
    expect(d.button('確認並儲存').disabled).toBe(false);
  });

  it('計算期間又改條件，舊結果不採用', async () => {
    await openWork();
    const old = d.http.expectOne((r) => r.url.endsWith('/preview'));
    await d.type('#days', '9');
    old.flush(preview());
    await d.settle();
    expect(d.button('確認並儲存').disabled).toBe(true);
    d.drain();
  });

  it.each([
    ['#days', '0', '天數請輸入'],
    ['#days', 'abc', '天數請輸入'],
    ['#start', '', '請填開始日期'],
  ])('%s=%s 不送出', async (field, value, message) => {
    await open();
    await d.type(field, value);
    await d.click('重新預覽');
    expect(d.alerts[0]).toContain(message);
  });

  it('缺假日資料：說明年份並引導手動', async () => {
    await openWork();
    await d.fail('POST', PREVIEW, 'HOLIDAY_DATA_INCOMPLETE', 422, { missingYears: [2028] });
    expect(d.alerts[0]).toContain('2028 年');
    expect(d.button('確認並儲存').disabled).toBe(true);
    expect(d.el.querySelector('a[href="/works/w1/manual"]')).not.toBeNull();
    d.drain();
  });

  it('假日資料在預覽後更新：重算並請使用者再確認，不自動儲存', async () => {
    await open();
    await d.click('確認並儲存');
    await d.fail('PUT', '/works/w1/schedule', 'CALENDAR_CHANGED', 409);
    await d.reply('GET', '/holiday-calendar/holidays', holidays(2026, {}, 'v2'));
    await d.reply(
      'POST',
      PREVIEW,
      preview({ calendarVersions: [{ year: 2026, versionId: 'v2' }] }),
    );
    expect(d.text).toContain('官方假日資料剛更新，已重新計算');
    await d.click('確認並儲存');
    const req = await d.reply('PUT', '/works/w1/schedule', {});
    expect(req.body).toMatchObject({ calendarVersions: [{ versionId: 'v2' }] });
    d.drain();
  });

  it('工作在預覽後被改過：用新版本重算', async () => {
    await open();
    await d.click('確認並儲存');
    await d.fail('PUT', '/works/w1/schedule', 'VERSION_CONFLICT', 409);
    await d.reply('GET', '/works/w1', work('w1', { version: 7 }));
    const req = await d.reply('POST', PREVIEW, preview({ version: 7 }));
    expect(req.body).toMatchObject({ version: 7 });
    expect(d.text).toContain('在別的地方被改過，已重新計算');
  });

  it('已完成的工作不能排程', async () => {
    await openWork({ status: 'COMPLETED' });
    expect(d.text).toContain('工作已完成，不能調整日期');
    expect(d.el.querySelector('form')).toBeNull();
  });
});
