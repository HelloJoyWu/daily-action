import { dayView, page, record, summary, work, workType } from '../../testing/fixtures';
import { PageDriver, freezeToday } from '../../testing/page-driver';
import type { DayView } from '../../core/api.service';

const TODAY = '2026-12-23';

describe('DailyPage', () => {
  let d: PageDriver;

  const replyDay = (view: DayView) => d.reply('GET', '/daily-records', view);
  const replyChoices = async (
    works = [work('w1'), work('w2'), work('w3', { status: 'COMPLETED' })],
  ) => {
    await d.reply('GET', '/works', page(works));
    await d.reply('GET', '/work-types', page([workType('t1', 'ECN')]));
  };
  const open = async (view = dayView(TODAY), url = '/daily') => {
    await d.open(url);
    const req = await replyDay(view);
    await replyChoices();
    return req;
  };
  const field = <T extends HTMLElement = HTMLInputElement>(s: string) => d.el.querySelector<T>(s)!;
  const set = async (s: string, value: string, event = 'input') => {
    const el = field<HTMLInputElement>(s);
    el.value = value;
    el.dispatchEvent(new Event(event));
    await d.settle();
  };
  const fill = async (hours = '1.5', content = '改料號') => {
    await set('#new-workId', 'w2', 'change');
    await set('#new-hours', hours);
    await set('#new-content', content);
  };

  beforeEach(() => {
    freezeToday(TODAY);
    d = new PageDriver();
  });

  afterEach(() => {
    vi.useRealTimers();
    d.http.verify();
  });

  it('預設今天：顯示時數與紀錄；不能切到明天', async () => {
    const req = await open(
      dayView(TODAY, [
        record('a', { content: '第一行\n第二行' }),
        record('b', { durationHours: 2 }),
      ]),
    );
    expect(req.params.get('date')).toBe(TODAY);
    expect(d.text).toContain('已填 3.5 小時');
    expect(d.text).toContain('還能填 20.5 小時');
    expect(d.el.querySelectorAll('.list li')).toHaveLength(2);
    expect(d.button('後一天').disabled).toBe(true);
    expect(d.text).not.toContain('回到今天');
  });

  it('切換日期寫進網址；保留打到一半的內容', async () => {
    await open();
    await set('#new-content', '寫到一半');
    await d.click('前一天');
    const req = await replyDay(dayView('2026-12-22'));
    expect(req.params.get('date')).toBe('2026-12-22');
    expect(d.url).toBe('/daily?date=2026-12-22');
    expect(d.text).toContain('新增 2026-12-22 的紀錄');
    expect(field('#new-content').value).toBe('寫到一半');
    await d.click('回到今天');
    await replyDay(dayView(TODAY));
    expect(d.url).toBe('/daily');
  });

  it.each(['2026-12-24', '2026-02-30', 'abc'])('網址日期 %s 不合法時顯示今天', async (date) => {
    const req = await open(dayView(TODAY), `/daily?date=${date}`);
    expect(req.params.get('date')).toBe(TODAY);
  });

  it('最早日期：不能再往前，後一天仍可用', async () => {
    const early = await open(dayView('1000-01-02'), '/daily?date=1000-01-02');
    expect(early.params.get('date')).toBe('1000-01-02');
    expect(d.button('前一天').disabled).toBe(false);
    await d.click('前一天');
    const first = await replyDay(dayView('1000-01-01'));
    expect(first.params.get('date')).toBe('1000-01-01');
    expect(d.button('前一天').disabled).toBe(true);

    await d.click('前一天');
    expect(d.url).toBe('/daily?date=1000-01-01');
    expect(field('input[aria-label=日期]').value).toBe('1000-01-01');
    expect(d.text).toContain('新增 1000-01-01 的紀錄');

    await d.click('後一天');
    await replyDay(dayView('1000-01-02'));
    expect(d.url).toBe('/daily?date=1000-01-02');
  });

  it('直接挑日期；未來或清空不採用', async () => {
    await open();
    for (const value of ['2026-12-24', '']) {
      await set('input[aria-label=日期]', value, 'change');
      expect(field('input[aria-label=日期]').value).toBe(TODAY);
    }
    await set('input[aria-label=日期]', '2026-11-30', 'change');
    await replyDay(dayView('2026-11-30'));
    expect(d.url).toBe('/daily?date=2026-11-30');
  });

  it('選單：預設不關聯；當天有排的在最前面且不重複，只排一項也不自動選', async () => {
    await open(dayView(TODAY, [], [summary('w2')]));
    const groups = [...d.el.querySelectorAll('#new-workId optgroup')].map((g) => [
      g.getAttribute('label'),
      ...[...g.querySelectorAll('option')].map((o) => o.value),
    ]);
    expect(groups).toEqual([
      ['這天有排的工作', 'w2'],
      ['其他進行中的工作', 'w1'],
      ['已完成的工作', 'w3'],
    ]);
    expect(field('#new-workId').value).toBe('');
    expect(field<HTMLSelectElement>('#new-workId').selectedOptions[0].text).toBe('不關聯工作');
    expect(d.text).toContain('關聯工作（選填）');
  });

  it('從工作內容頁帶入工作', async () => {
    await open(dayView(TODAY, [], [summary('w2')]), '/daily?work=w3');
    expect(field('#new-workId').value).toBe('w3');
  });

  it('網址帶入不存在的工作時清掉並說明，不會默默存成未關聯', async () => {
    await open(dayView(TODAY), '/daily?work=gone');
    expect(field('#new-workId').value).toBe('');
    expect(d.alerts).toEqual([expect.stringContaining('已經被刪除')]);
    await set('#new-workId', 'w1', 'change');
    expect(d.alerts).toEqual([]);
  });

  it('工作清單載入前，已帶入的工作不會顯示成不關聯', async () => {
    await d.open('/daily?work=w1');
    await replyDay(dayView(TODAY));
    const selected = () => field<HTMLSelectElement>('#new-workId').selectedOptions[0].text;
    expect(selected()).toBe('（已選的工作）');
    await replyChoices();
    expect(selected()).toBe('工作 w1');
  });

  it('REC-01：沒有任何工作，不選工作也能新增', async () => {
    await d.open('/daily');
    await replyDay(dayView(TODAY));
    await replyChoices([]);
    await set('#new-hours', '1');
    await set('#new-content', '開會');
    await d.click('新增紀錄');
    const unlinked = record('x', { workId: null, work: null });
    const req = await d.reply('POST', '/daily-records', unlinked);
    expect(req.body).toEqual({
      workId: null,
      date: TODAY,
      durationHours: 1,
      content: '開會',
    });
    await replyDay(dayView(TODAY, [unlinked]));
    expect(field('.list li').textContent).toContain('未關聯工作');
    expect(d.el.querySelector('.list a')).toBeNull();
  });

  it.each([
    ['建立關聯', null, 'w2', 'w2'],
    ['解除關聯', 'w1', '', null],
  ])('API-02：%s只改工作', async (_, before, choice, after) => {
    const original = record('a', { workId: before, work: before ? summary(before) : null });
    await open(dayView(TODAY, [original]));
    await d.click(`修改 ${before ? '工作 w1' : '未關聯工作'} 1.5 小時`);
    expect(field('#edit-a-workId').value).toBe(before ?? '');
    await set('#edit-a-workId', choice, 'change');
    await d.click('儲存');
    const req = await d.reply('PATCH', '/daily-records/a', record('a'));
    expect(req.body).toEqual({
      version: 1,
      workId: after,
      date: TODAY,
      durationHours: 1.5,
      content: '內容 a',
    });
    await replyDay(dayView(TODAY));
  });

  it('空白送出：逐欄說明，不發出請求', async () => {
    await open();
    await d.click('新增紀錄');
    expect(d.alerts).toEqual([expect.stringContaining('0.1～24'), '請寫下做了什麼。']);
  });

  it('新增：送出後清空時數與內容、保留工作，並更新當日', async () => {
    await open();
    await fill('１．５', ' 改料號 ');
    await d.click('新增紀錄');
    const req = await d.reply('POST', '/daily-records', record('x'));
    expect(req.body).toEqual({
      workId: 'w2',
      date: TODAY,
      durationHours: 1.5,
      content: '改料號',
    });
    await replyDay(dayView(TODAY, [record('x')]));
    expect(d.text).toContain('已新增 1.5 小時');
    expect(field('#new-workId').value).toBe('w2');
    expect([field('#new-hours').value, field('#new-content').value]).toEqual(['', '']);
  });

  it('超過上限：保留輸入、說明還剩多少，並更新當日時數', async () => {
    await open();
    await fill('5');
    await d.click('新增紀錄');
    await d.fail('POST', '/daily-records', 'DAILY_HOURS_EXCEEDED', 422, {
      date: TODAY,
      recordedHours: 20.5,
      remainingHours: 3.5,
    });
    await replyDay(dayView(TODAY, [record('a', { durationHours: 20.5 })]));
    await replyChoices();
    expect(d.alerts).toEqual(['2026-12-23 已填 20.5 小時，最多還能填 3.5 小時。']);
    expect(field('#new-hours').value).toBe('5');
    expect(field('#new-content').value).toBe('改料號');
    expect(d.text).toContain('已填 20.5 小時');
  });

  it('工作剛被刪除：說明後才能改選或存成未關聯，內容保留', async () => {
    await open();
    await fill();
    await d.click('新增紀錄');
    await d.fail('POST', '/daily-records', 'WORK_NOT_FOUND', 404);
    await replyDay(dayView(TODAY));
    await replyChoices([work('w1')]);
    expect(d.alerts).toEqual(['這項工作已經被刪除。請改選別的工作，或直接儲存成不關聯工作。']);
    expect(field('#new-workId').value).toBe('');
    expect(field('#new-content').value).toBe('改料號');
  });

  it('其他錯誤顯示後端訊息，可再送一次', async () => {
    await open();
    await fill();
    await d.click('新增紀錄');
    await d.fail('POST', '/daily-records', 'TRANSACTION_RETRY_REQUIRED', 503);
    expect(d.alerts).toEqual(['訊息 TRANSACTION_RETRY_REQUIRED']);
    expect(d.button('新增紀錄').disabled).toBe(false);
  });

  it('修改：帶入原值與 version；移到其他日期時說明去向', async () => {
    await open(dayView(TODAY, [record('a', { version: 3 })]));
    await d.click('修改 工作 w1 1.5 小時');
    expect(field('#edit-a-hours').value).toBe('1.5');
    await set('#edit-a-date', '2026-12-20');
    await set('#edit-a-hours', '2');
    await d.click('儲存');
    const req = await d.reply('PATCH', '/daily-records/a', record('a'));
    expect(req.body).toEqual({
      version: 3,
      workId: 'w1',
      date: '2026-12-20',
      durationHours: 2,
      content: '內容 a',
    });
    await replyDay(dayView(TODAY));
    expect(d.text).toContain('已把紀錄移到 2026-12-20');
    expect(d.text).toContain('這天還沒有紀錄');
  });

  it('修改時不能選未來日期；取消不送出', async () => {
    await open(dayView(TODAY, [record('a')]));
    await d.click('修改 工作 w1 1.5 小時');
    await set('#edit-a-date', '2026-12-24');
    await d.click('儲存');
    expect(d.alerts).toEqual(['不能填未來的日期。']);
    await d.click('取消');
    expect(d.text).toContain('內容 a');
  });

  it('修改衝突：保留輸入，可載入最新內容', async () => {
    await open(dayView(TODAY, [record('a')]));
    await d.click('修改 工作 w1 1.5 小時');
    await set('#edit-a-content', '我的版本');
    await d.click('儲存');
    await d.fail('PATCH', '/daily-records/a', 'VERSION_CONFLICT', 409);
    expect(d.alerts[0]).toContain('你填的內容還在畫面上');
    expect(field('#edit-a-content').value).toBe('我的版本');
    await d.click('載入最新內容');
    await replyDay(dayView(TODAY, [record('a', { content: '別人的版本', version: 2 })]));
    await replyChoices();
    expect(d.text).toContain('別人的版本');
    expect(d.alerts).toEqual([]);
  });

  it('刪除要先確認', async () => {
    await open(dayView(TODAY, [record('a')]));
    await d.click('刪除 工作 w1 1.5 小時');
    expect(d.text).toContain('無法復原');
    await d.click('保留');
    await d.click('刪除 工作 w1 1.5 小時');
    await d.click('刪除紀錄');
    const req = await d.reply('DELETE', '/daily-records/a', null);
    expect(req.body).toEqual({ version: 1 });
    await replyDay(dayView(TODAY));
    expect(d.text).toContain('已刪除 1.5 小時的紀錄');
  });

  it('紀錄已被別處刪除時更新清單', async () => {
    await open(dayView(TODAY, [record('a')]));
    await d.click('刪除 工作 w1 1.5 小時');
    await d.click('刪除紀錄');
    await d.fail('DELETE', '/daily-records/a', 'DAILY_RECORD_NOT_FOUND', 404);
    await replyDay(dayView(TODAY));
    await replyChoices();
    expect(d.text).toContain('已經被刪除，清單已更新');
  });

  it('載入失敗可重試', async () => {
    await d.open('/daily');
    await d.fail('GET', '/daily-records', 'INTERNAL_ERROR', 500);
    await replyChoices();
    expect(d.alerts).toEqual(['訊息 INTERNAL_ERROR']);
    await d.click('重新載入');
    await replyDay(dayView(TODAY));
    await replyChoices();
    expect(d.alerts).toEqual([]);
  });

  it('頁面開到隔天，切回視窗後可以前往新的今天', async () => {
    await open();
    freezeToday('2026-12-24');
    window.dispatchEvent(new Event('focus'));
    await d.settle();
    expect(d.button('後一天').disabled).toBe(false);
    await d.click('後一天');
    const req = await replyDay(dayView('2026-12-24'));
    expect(req.params.get('date')).toBe('2026-12-24');
  });
});
