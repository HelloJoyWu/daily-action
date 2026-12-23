import {
  calendarDay,
  calendarMonth,
  dayView,
  holidays,
  page,
  planned,
  record,
  summary,
  work,
  workType,
} from '../../testing/fixtures';
import { PageDriver, freezeToday, stubDialog } from '../../testing/page-driver';
import type { CalendarMonth, Work } from '../../core/api.service';

const TODAY = '2026-12-23';
const DONE = { ...summary('w9', '舊工作'), status: 'COMPLETED' as const };

describe('CalendarPage', () => {
  let d: PageDriver;

  const DECEMBER = calendarMonth(
    '2026-12',
    [summary('w1', '修改 BOM'), summary('w2', '更新 ECN'), DONE],
    [calendarDay('2026-12-22', ['w9'], { w9: 2 }), calendarDay(TODAY, ['w1'], { w1: 1.5 })],
  );

  const open = async (
    data: CalendarMonth = DECEMBER,
    { url = '/calendar', date = TODAY, unscheduled = [] as Work[], total = 0 } = {},
  ) => {
    await d.open(url);
    await d.reply('GET', '/calendar', data);
    await d.reply('GET', '/daily-records', dayView(date, date === TODAY ? [record('a')] : []));
    await d.reply('GET', '/work-types', page([workType('t1', 'ECN')]));
    await d.reply(
      'GET',
      '/works/unscheduled',
      page(unscheduled, { pageSize: 6, total: total || unscheduled.length }),
    );
    await d.reply(
      'GET',
      '/holiday-calendar/holidays',
      holidays(Number(date.slice(0, 4)), { '2026-12-25': '行憲紀念日' }),
    );
  };
  const reloaded = async (month: CalendarMonth, date: string) => {
    await d.reply('GET', '/calendar', month);
    await d.reply('GET', '/work-types', page([workType('t1', 'ECN')]));
    await d.reply('GET', '/works/unscheduled', page([]));
    // 重新載入目前日期後才切到新日期，較早的請求會被取消
    const day = d.http.match((r) => r.url.endsWith('/daily-records') && r.method === 'GET');
    const live = day.filter((r) => !r.cancelled);
    expect(live).toHaveLength(1);
    expect(live[0].request.params.get('date')).toBe(date);
    live[0].flush(dayView(date));
    await d.settle();
  };
  const chip = (title: string) =>
    [...d.el.querySelectorAll<HTMLElement>('.chip')].find((c) => c.textContent!.includes(title))!;
  const fire = async (el: HTMLElement, type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    await d.settle();
    return event;
  };
  const drag = async (from: HTMLElement, to: string) => {
    await fire(from, 'dragstart');
    const over = await fire(d.cell(to), 'dragover');
    await fire(d.cell(to), 'drop');
    await fire(from, 'dragend');
    return over.defaultPrevented;
  };
  const summaryOf = (date: string) =>
    d.cell(date).querySelector('.recorded')?.textContent!.replace(/\s+/g, ' ').trim();
  const dialog = () => d.el.querySelector('dialog');
  const pick = (value: string) => d.type('#move-to', value);

  beforeEach(() => {
    freezeToday(TODAY);
    stubDialog();
    d = new PageDriver();
  });

  afterEach(() => {
    vi.useRealTimers();
    d.http.verify();
  });

  it('顯示當月排程、每日時數、總時數與類型時數', async () => {
    await open();
    expect(d.cell(TODAY).textContent).toContain('修改 BOM');
    expect(summaryOf(TODAY)).toBe('已記錄 1.5 小時 · 1 筆');
    expect(d.cell('2026-12-25').textContent).toContain('行憲紀念日');
    expect(chip('舊工作').textContent).toContain('✓');
    expect(d.text).toContain('這個月已填 3.5 小時');
    expect(d.text).toContain('ECN 3.5 小時');
    expect(d.button('12 月 23 日，週三，今天，排 1 項，已記錄 1.5 小時，1 筆')).toBeTruthy();
    expect(d.el.querySelector<HTMLAnchorElement>('a[download]')!.getAttribute('href')).toBe(
      '/api/v1.1/calendar/export?month=2026-12',
    );
  });

  it('CR UI-02：有紀錄才有摘要；只有未關聯紀錄也算', async () => {
    await open(
      calendarMonth(
        '2026-12',
        [summary('w1')],
        [
          calendarDay('2026-12-21', ['w1'], { w1: 8 }, [1.5]),
          calendarDay('2026-12-22', [], {}, [0.5, 2]),
          calendarDay('2026-12-24', ['w1']),
        ],
      ),
    );
    expect(summaryOf('2026-12-21')).toBe('已記錄 9.5 小時 · 2 筆');
    expect(summaryOf('2026-12-22')).toBe('已記錄 2.5 小時 · 2 筆');
    expect(summaryOf('2026-12-24')).toBeUndefined();
    expect(summaryOf('2026-12-28')).toBeUndefined();
    expect(d.text).toContain('這個月已填 12 小時');
    expect(d.text).toContain('ECN 8 小時');
    expect(d.text).toContain('未關聯工作 4 小時');
  });

  it('CR UI-03：點摘要看明細；紀錄在前，未關聯沒有連結；摘要不可拖曳', async () => {
    await open(calendarMonth('2026-12', [], [calendarDay('2026-12-22', [], { w1: 1.5 }, [2])]));
    const recorded = d.cell('2026-12-22').querySelector<HTMLElement>('.recorded')!;
    expect(recorded.closest('[draggable=true]')).toBeNull();
    recorded.click();
    await d.settle();
    await d.reply(
      'GET',
      '/daily-records',
      dayView('2026-12-22', [
        record('a'),
        record('b', { workId: null, work: null, durationHours: 2 }),
      ]),
    );
    expect(d.url).toBe('/calendar?date=2026-12-22');
    expect([...d.el.querySelectorAll('.side h3')].map((h) => h.textContent)).toEqual([
      '實際紀錄',
      '排定的工作',
    ]);
    expect(d.el.querySelector('.totals')!.textContent).toMatch(/3\.5\s*小時\s*2\s*筆/);
    const items = [...d.el.querySelectorAll('[aria-label=實際紀錄] li')];
    expect(items.map((i) => !!i.querySelector('a'))).toEqual([true, false]);
    expect(items[1].textContent).toContain('未關聯工作');
    expect(d.text).toContain('這天沒有排定工作，已有的實際紀錄仍保留。');
  });

  it('UI-02：一天很多項時顯示還有 N 項；明細列出全部', async () => {
    const works = ['a', 'b', 'c', 'd', 'e'].map((id) => summary(id));
    await open(
      calendarMonth('2026-12', works, [
        calendarDay(
          TODAY,
          works.map((w) => w.id),
        ),
      ]),
    );
    expect(d.cell(TODAY).querySelectorAll('.chip')).toHaveLength(3);
    expect(d.cell(TODAY).textContent).toContain('還有 2 項');
    expect(d.el.querySelectorAll('[aria-label=排定的工作] li')).toHaveLength(5);
    expect(d.el.querySelector('a[download]')).toBeNull();
  });

  it('UI-01、UI-03：選日期寫進網址；未來沒有填紀錄的連結', async () => {
    await open();
    const link = () => d.el.querySelector<HTMLAnchorElement>('a[href^="/daily"]');
    expect(link()!.getAttribute('href')).toBe('/daily');
    d.cell('2026-12-22').click();
    await d.settle();
    await d.reply('GET', '/daily-records', dayView('2026-12-22'));
    expect(d.url).toBe('/calendar?date=2026-12-22');
    expect(link()!.getAttribute('href')).toBe('/daily?date=2026-12-22');
    expect(d.text).toContain('已完成');
    d.cell('2026-12-24').click();
    await d.settle();
    await d.reply('GET', '/daily-records', dayView('2026-12-24'));
    expect(link()).toBeNull();
    await d.click('回到今天');
    await d.reply('GET', '/daily-records', dayView(TODAY));
    expect(d.url).toBe('/calendar');
  });

  it.each(['abc', '2026-02-30', '0999-12-31'])('網址日期 %s 不合法時顯示今天', async (date) => {
    await open(DECEMBER, { url: `/calendar?date=${date}` });
    expect(d.text).toContain(`${TODAY} 週三`);
  });

  it('UI-05：快速切換月份只採用最後一次；切換中不顯示舊月份', async () => {
    await open();
    await d.click('下個月');
    expect(d.url).toBe('/calendar?date=2027-01-01');
    expect(d.el.querySelector('.chip')).toBeNull();
    const [first] = d.http.match((r) => r.url.endsWith('/calendar'));
    d.http.match((r) => r.url.endsWith('/daily-records'));
    await d.reply('GET', '/holiday-calendar/holidays', holidays(2027));
    await d.click('上個月');
    expect(first.cancelled).toBe(true);
    expect(d.url).toBe('/calendar');
    await d.reply('GET', '/calendar', DECEMBER);
    await d.reply('GET', '/daily-records', dayView(TODAY));
    expect(d.cell(TODAY).textContent).toContain('修改 BOM');
  });

  it('UI-05：讀取失敗可以重試', async () => {
    await d.open('/calendar');
    await d.fail('GET', '/calendar', 'X', 500);
    d.http
      .match((r) => !r.url.endsWith('/holidays'))
      .forEach((r) => r.flush(r.request.url.endsWith('daily-records') ? dayView(TODAY) : page([])));
    await d.reply('GET', '/holiday-calendar/holidays', holidays(2026));
    expect(d.alerts).toEqual(['訊息 X']);
    await d.click('重新載入');
    await reloaded(DECEMBER, TODAY);
    expect(d.alerts).toEqual([]);
    expect(d.cell(TODAY).textContent).toContain('修改 BOM');
  });

  it.each([
    ['1000-01-01', '上個月'],
    ['9999-12-31', '下個月'],
  ])('UI-04：%s 不能再切%s', async (date, label) => {
    await open(calendarMonth(date.slice(0, 7)), { url: `/calendar?date=${date}`, date });
    expect(d.button(label).disabled).toBe(true);
  });

  it('頁面開過午夜後，回到今天仍有反應', async () => {
    await open();
    vi.setSystemTime(new Date('2026-12-24T04:00:00Z'));
    window.dispatchEvent(new Event('focus'));
    await d.settle();
    await d.click('回到今天');
    await d.reply('GET', '/daily-records', dayView('2026-12-24'));
    expect(d.text).toContain('2026-12-24 週四');
  });

  describe('改期', () => {
    it('DRAG-02：拖曳後要確認才寫入；只換一天，其他日期照送', async () => {
      await open();
      expect(await drag(chip('修改 BOM'), '2026-12-24')).toBe(true);
      await d.reply(
        'GET',
        '/works/w1/schedule',
        page([planned('2026-12-21'), planned(TODAY), planned('2027-01-04')]),
      );
      expect(dialog()!.textContent).toContain(`原本排在 ${TODAY} 週三`);
      expect(d.el.querySelector<HTMLInputElement>('#move-to')!.value).toBe('2026-12-24');
      await d.click('儲存');
      const req = await d.reply('PUT', '/works/w1/schedule', {});
      expect(req.body).toEqual({
        version: 7,
        mode: 'MANUAL',
        dates: [{ date: '2026-12-21' }, { date: '2027-01-04' }, { date: '2026-12-24' }],
        calendarVersions: [{ year: 2026, versionId: 'v2026' }],
      });
      await reloaded(DECEMBER, '2026-12-24');
      expect(dialog()).toBeNull();
      expect(d.text).toContain(`已把「修改 BOM」從 ${TODAY} 改到 2026-12-24。`);
      expect(d.url).toBe('/calendar?date=2026-12-24');
    });

    it('DRAG-02：取消完全不變', async () => {
      await open();
      await drag(chip('修改 BOM'), '2026-12-24');
      await d.reply('GET', '/works/w1/schedule', page([planned(TODAY)]));
      await d.click('取消');
      expect(dialog()).toBeNull();
      expect(d.url).toBe('/calendar');
    });

    it.each([
      ['2026-12-25', '行憲紀念日', { holidayOverride: true }, 'v2026'],
      ['2026-12-26', '週末', { holidayOverride: true }, 'v2026'],
      ['2027-01-04', '沒有官方假日資料', { unverifiedConfirmed: true }, null],
      [
        '2027-01-02',
        '沒有官方假日資料',
        { holidayOverride: true, unverifiedConfirmed: true },
        null,
      ],
    ])('DRAG-03：%s 說明原因並送出確認', async (to, reason, flags, versionId) => {
      await open();
      await d.click('改到別天：修改 BOM');
      await d.reply('GET', '/works/w1/schedule', page([planned(TODAY)]));
      expect(d.button('儲存').disabled).toBe(true);
      await pick(to);
      if (to.startsWith('2027')) {
        // 核對假日前不能儲存
        expect(dialog()!.querySelector<HTMLButtonElement>('.actions button')!.disabled).toBe(true);
        await d.reply('GET', '/holiday-calendar/holidays', holidays(2027, {}, null));
      }
      expect(dialog()!.textContent).toContain(reason);
      await d.click('我確定要排在這天');
      const req = d.http.expectOne((r) => r.method === 'PUT');
      expect(req.request.body).toMatchObject({
        dates: [{ date: to, ...flags }],
        calendarVersions: [{ year: Number(to.slice(0, 4)), versionId }],
      });
    });

    it('DRAG-04：已完成的不能拖；不能放在同一天或已排的日期', async () => {
      const both = calendarMonth(
        '2026-12',
        [summary('w1', '修改 BOM'), DONE],
        [calendarDay('2026-12-22', ['w9', 'w1']), calendarDay(TODAY, ['w1'])],
      );
      await open(both);
      expect(chip('舊工作').getAttribute('draggable')).toBe('false');
      expect(await drag(chip('舊工作'), '2026-12-24')).toBe(false);
      expect(await drag(chip('修改 BOM'), TODAY)).toBe(false);
      expect(await drag(chip('修改 BOM'), '2026-12-22')).toBe(false);
      expect(dialog()).toBeNull();
    });

    it('DRAG-04：以日期欄選到已排或原本的日期時說明，不能儲存', async () => {
      await open();
      await d.click('改到別天：修改 BOM');
      await d.reply('GET', '/works/w1/schedule', page([planned(TODAY), planned('2027-02-01')]));
      await pick(TODAY);
      expect(d.alerts).toEqual(['和原本是同一天，請選別的日期。']);
      await pick('2027-02-01');
      await d.reply('GET', '/holiday-calendar/holidays', holidays(2027));
      expect(d.alerts).toEqual(['這項工作在這天已經排了，請選別的日期。']);
      expect(d.button('儲存').disabled).toBe(true);
    });

    it('DRAG-05：從還沒排日期拖到某一天', async () => {
      await open(DECEMBER, { unscheduled: [work('w5', { version: 3 })] });
      const item = d.el.querySelector<HTMLElement>('li[draggable=true]')!;
      expect(await drag(item, '2026-12-28')).toBe(true);
      await d.reply('GET', '/works/w5/schedule', page([]));
      await d.click('儲存');
      const req = await d.reply('PUT', '/works/w5/schedule', {});
      expect(req.body).toMatchObject({ version: 3, dates: [{ date: '2026-12-28' }] });
      await reloaded(DECEMBER, '2026-12-28');
      expect(d.text).toContain('已把「工作 w5」排到 2026-12-28。');
      expect(d.text).not.toContain('還沒排日期');
    });

    it('版本衝突：說明沒有儲存並更新月曆', async () => {
      await open();
      await drag(chip('修改 BOM'), '2026-12-24');
      await d.reply('GET', '/works/w1/schedule', page([planned(TODAY)]));
      await d.click('儲存');
      await d.fail('PUT', '/works/w1/schedule', 'VERSION_CONFLICT', 409);
      await reloaded(DECEMBER, TODAY);
      expect(dialog()).toBeNull();
      expect(d.text).toContain('所以沒有儲存');
    });

    it('原本的日期已在別處移除：不送出', async () => {
      await open();
      await drag(chip('修改 BOM'), '2026-12-24');
      await d.reply('GET', '/works/w1/schedule', page([planned('2026-12-28')]));
      await d.click('儲存');
      await reloaded(DECEMBER, TODAY);
      expect(d.text).toContain('所以沒有儲存');
    });

    it('假日資料剛更新：留在視窗並重新核對', async () => {
      await open();
      await drag(chip('修改 BOM'), '2026-12-24');
      await d.reply('GET', '/works/w1/schedule', page([planned(TODAY)]));
      await d.click('儲存');
      await d.fail('PUT', '/works/w1/schedule', 'CALENDAR_CHANGED', 409);
      expect(d.button('儲存').disabled).toBe(true);
      await d.reply(
        'GET',
        '/holiday-calendar/holidays',
        holidays(2026, { '2026-12-24': '補假' }, 'new'),
      );
      expect(dialog()!.textContent).toContain('這天是補假');
      await d.click('我確定要排在這天');
      const req = d.http.expectOne((r) => r.method === 'PUT');
      expect(req.request.body).toMatchObject({
        dates: [{ date: '2026-12-24', holidayOverride: true }],
        calendarVersions: [{ year: 2026, versionId: 'new' }],
      });
    });
  });

  it('還沒排日期太多時先顯示一部分', async () => {
    await open(DECEMBER, { unscheduled: [work('w5')], total: 8 });
    await d.click('顯示全部 8 項');
    const req = await d.reply('GET', '/works/unscheduled', page([work('w5')], { pageSize: 100 }));
    expect(req.params.get('pageSize')).toBe('100');
  });
});
