import { holidays, page, planned, work } from '../../testing/fixtures';
import { PageDriver, freezeToday } from '../../testing/page-driver';

describe('ManualSchedulePage', () => {
  let d: PageDriver;

  const replyLoad = async (dates: string[], change = {}) => {
    await d.reply('GET', '/works/w1', work('w1', { version: 2, ...change }));
    await d.reply('GET', '/works/w1/schedule', page(dates.map((x) => planned(x))));
  };
  const open = async (dates = ['2026-12-22', '2026-12-26']) => {
    await d.open('/works/w1/manual');
    await replyLoad(dates);
    await d.reply(
      'GET',
      '/holiday-calendar/holidays',
      holidays(2026, { '2026-12-25': '行憲紀念日' }),
    );
  };
  const pick = async (date: string) => {
    d.cell(date).click();
    await d.settle();
  };
  const confirm = async (id: string) => {
    d.el.querySelector<HTMLInputElement>(`#${id}`)!.click();
    await d.settle();
  };
  const canSave = () => !d.button('儲存日期').disabled;

  beforeEach(() => {
    freezeToday('2026-12-22');
    d = new PageDriver();
  });

  afterEach(() => {
    vi.useRealTimers();
    d.http.verify();
  });

  it('沒有變更時不能儲存；加入平日可直接儲存', async () => {
    await open();
    expect(canSave()).toBe(false);
    expect(d.text).toContain('日期沒有變更');
    await pick('2026-12-28');
    await pick('2026-12-22');
    expect(d.text).toContain('加入12/28');
    expect(d.text).toContain('移除12/22');
    expect(d.text).toContain('儲存後共 2 天');
    await d.click('儲存日期');
    const req = await d.reply('PUT', '/works/w1/schedule', {});
    expect(req.body).toEqual({
      version: 2,
      mode: 'MANUAL',
      dates: [{ date: '2026-12-26' }, { date: '2026-12-28' }],
      calendarVersions: [{ year: 2026, versionId: 'v2026' }],
    });
    expect(d.url).toBe('/works/w1');
    d.drain();
  });

  it('加入假日要勾確認；再加另一個假日需重新確認', async () => {
    await open();
    await pick('2026-12-25');
    expect(canSave()).toBe(false);
    expect(d.text).toContain('12/25 是週末或官方假日');
    await confirm('confirm-off');
    expect(canSave()).toBe(true);
    await pick('2026-12-27');
    expect(canSave()).toBe(false);
    await confirm('confirm-off');
    await d.click('儲存日期');
    const req = await d.reply('PUT', '/works/w1/schedule', {});
    expect(req.body).toMatchObject({
      dates: [
        { date: '2026-12-22' },
        { date: '2026-12-25', holidayOverride: true },
        { date: '2026-12-26' },
        { date: '2026-12-27', holidayOverride: true },
      ],
    });
    d.drain();
  });

  it('已儲存的週末移除後再加回，不用重新確認', async () => {
    await open();
    await pick('2026-12-26');
    await pick('2026-12-26');
    expect(d.el.querySelector('#confirm-off')).toBeNull();
    expect(d.text).toContain('日期沒有變更');
  });

  it('PO-13：缺資料年度要確認；週末兩種都要', async () => {
    await d.open('/works/w1/manual');
    await replyLoad([], { startDate: '2028-01-03' });
    await d.reply('GET', '/holiday-calendar/holidays', holidays(2028, {}, null));
    expect(d.text).toContain('2028 年還沒有官方假日資料');
    await pick('2028-01-03');
    expect(d.el.querySelector('#confirm-off')).toBeNull();
    await confirm('confirm-unverified');
    expect(canSave()).toBe(true);
    await pick('2028-01-08');
    expect(canSave()).toBe(false);
    await confirm('confirm-unverified');
    expect(canSave()).toBe(false);
    await confirm('confirm-off');
    await d.click('儲存日期');
    const req = await d.reply('PUT', '/works/w1/schedule', {});
    expect(req.body).toMatchObject({
      dates: [
        { date: '2028-01-03', unverifiedConfirmed: true },
        { date: '2028-01-08', unverifiedConfirmed: true, holidayOverride: true },
      ],
      calendarVersions: [{ year: 2028, versionId: null }],
    });
    expect(req.body.dates[0]).not.toHaveProperty('holidayOverride');
    d.drain();
  });

  it('假日還沒載入前不能點日期', async () => {
    await d.open('/works/w1/manual');
    await replyLoad([]);
    expect((d.cell('2026-12-28') as HTMLButtonElement).disabled).toBe(true);
    d.drain();
  });

  it('假日資料更新：換新月曆、保留選擇、清掉確認', async () => {
    await open();
    await pick('2026-12-25');
    await confirm('confirm-off');
    await d.click('儲存日期');
    await d.fail('PUT', '/works/w1/schedule', 'CALENDAR_CHANGED', 409);
    expect(canSave()).toBe(false);
    // 新版本把 12/25 改成上班日
    await d.reply('GET', '/holiday-calendar/holidays', holidays(2026, {}, 'v2'));
    expect(d.alerts[0]).toContain('官方假日資料剛更新');
    expect(d.el.querySelector('#confirm-off')).toBeNull();
    await d.click('儲存日期');
    const req = await d.reply('PUT', '/works/w1/schedule', {});
    expect(req.body).toMatchObject({ calendarVersions: [{ year: 2026, versionId: 'v2' }] });
    expect(req.body.dates).toContainEqual({ date: '2026-12-25' });
    d.drain();
  });

  it('版本衝突：保留選擇，可選擇載入最新', async () => {
    await open();
    await pick('2026-12-28');
    await d.click('儲存日期');
    await d.fail('PUT', '/works/w1/schedule', 'VERSION_CONFLICT', 409);
    expect(d.alerts[0]).toContain('你選的日期還在畫面上');
    expect(d.cell('2026-12-28').getAttribute('aria-pressed')).toBe('true');
    await d.click('放棄我的修改，載入最新日期');
    await replyLoad(['2026-12-30'], { version: 5 });
    expect(d.alerts).toEqual([]);
    expect(d.cell('2026-12-28').getAttribute('aria-pressed')).toBe('false');
    expect(d.cell('2026-12-30').getAttribute('aria-pressed')).toBe('true');
  });

  it.each([
    ['9999-12-31', '9999 年 12 月', '下個月', '上個月', '9999 年 11 月', '9999-12-31'],
    ['1000-01-01', '1000 年 1 月', '上個月', '下個月', '1000 年 2 月', '1000-01-01'],
  ])(
    'M1-QA-001：%s 所在月份不能再越界，可往回切換',
    async (startDate, title, blocked, back, neighbor, date) => {
      await d.open('/works/w1/manual');
      await replyLoad([], { startDate });
      const year = Number(startDate.slice(0, 4));
      await d.reply('GET', '/holiday-calendar/holidays', holidays(year, {}, null));
      expect(d.button(blocked).disabled).toBe(true);
      await d.click(blocked);
      expect(d.text).toContain(title);
      expect(d.cell(date)).not.toBeNull();
      await d.click(back);
      expect(d.text).toContain(neighbor);
      expect(d.button(blocked).disabled).toBe(false);
      await d.click(blocked);
      expect(d.text).toContain(title);
      // afterEach 的 http.verify() 會確認沒有多發非法年度的請求
      expect(d.alerts).toEqual([]);
    },
  );

  it('日期按鈕讀得出完整日期與假日名稱', async () => {
    await open();
    expect(d.cell('2026-12-25').getAttribute('aria-label')).toBe('12 月 25 日，週五，行憲紀念日');
  });
});
