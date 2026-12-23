import { holidays, page, planned, record, work, workType } from '../../testing/fixtures';
import { PageDriver, freezeToday, stubDialog } from '../../testing/page-driver';

const DATES = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-26', '2026-12-31'];

describe('WorkDetailPage', () => {
  let d: PageDriver;

  const replyRecords = (items: object[] = [], change = {}) =>
    d.reply('GET', '/works/w1/daily-records', {
      ...page(items),
      totalHours: 0,
      ...change,
    });
  const replyLoad = async (change = {}, dates = DATES) => {
    await replyRecords();
    await d.reply('GET', '/work-types', page([workType('t1', 'BOM')]));
    await d.reply(
      'GET',
      '/works/w1',
      work('w1', {
        title: '修改 BOM',
        version: 3,
        hasSchedule: !!dates.length,
        plannedDateCount: dates.length,
        firstPlannedDate: dates[0] ?? null,
        ...change,
      }),
    );
    await d.reply(
      'GET',
      '/works/w1/schedule',
      page(dates.map((x) => planned(x, x === '2026-12-26' ? { source: 'MANUAL' } : {}))),
    );
  };
  const open = async (change = {}, dates = DATES) => {
    await d.open('/works/w1');
    await replyLoad(change, dates);
    await d.reply(
      'GET',
      '/holiday-calendar/holidays',
      holidays(2026, { '2026-12-25': '行憲紀念日' }),
    );
  };

  beforeEach(() => {
    freezeToday('2026-12-22');
    stubDialog();
    d = new PageDriver();
  });

  afterEach(() => {
    vi.useRealTimers();
    d.http.verify();
  });

  it('月曆標出已排日期、來源、假日名稱與今天', async () => {
    await open();
    expect(d.text).toContain('2026 年 12 月');
    expect(d.cell('2026-12-21').textContent).toContain('自動');
    expect(d.cell('2026-12-26').textContent).toContain('手動');
    expect(d.cell('2026-12-25').textContent).toContain('行憲紀念日');
    expect(d.cell('2026-12-25').classList).toContain('off');
    expect(d.cell('2026-12-22').textContent).toContain('今天');
    expect(d.el.querySelectorAll('.cell.on')).toHaveLength(5);
    // 12/1 是週二，前面空一格
    expect(d.cell('2026-12-01').style.gridColumnStart).toBe('2');
  });

  it('切換月份：跨年載入新年度，缺資料時說明', async () => {
    await open();
    await d.click('下個月');
    const req = await d.reply('GET', '/holiday-calendar/holidays', holidays(2027, {}, null));
    expect(req.params.get('year')).toBe('2027');
    expect(d.text).toContain('2027 年還沒有官方假日資料');
    await d.click('上個月');
    expect(d.cell('2026-12-25').textContent).toContain('行憲紀念日');
  });

  it('完成前列出明天起會取消的日期；先不要就不送出', async () => {
    await open();
    await d.click('標示完成');
    const dialog = d.el.querySelector('dialog')!;
    expect(dialog.textContent).toContain('明天起的 3 天排程會取消：12/23、12/26、12/31');
    await d.click('先不要');
    expect(d.el.querySelector('dialog')).toBeNull();
  });

  it('確認完成後重新載入', async () => {
    await open();
    await d.click('標示完成');
    [...d.el.querySelectorAll<HTMLButtonElement>('dialog button')][0].click();
    await d.settle();
    const req = await d.reply('PATCH', '/works/w1/status', work('w1'));
    expect(req.body).toEqual({ version: 3, status: 'COMPLETED' });
    await replyLoad({ status: 'COMPLETED', version: 4 }, DATES.slice(0, 2));
    expect(d.text).toContain('已完成');
    expect(d.text).not.toContain('自動排程');
    expect(d.el.querySelectorAll('.cell.on')).toHaveLength(2);
  });

  it('重新開啟', async () => {
    await open({ status: 'COMPLETED' });
    await d.click('重新開啟');
    const req = await d.reply('PATCH', '/works/w1/status', work('w1'));
    expect(req.body).toEqual({ version: 3, status: 'IN_PROGRESS' });
    await replyLoad({ version: 4 });
    expect(d.text).toContain('自動排程');
  });

  it('刪除要確認，說明無法復原；A9：沒有復原功能', async () => {
    await open();
    await d.click('刪除');
    expect(d.el.querySelector('dialog')!.textContent).toContain('無法復原');
    await d.click('刪除工作');
    const req = await d.reply('DELETE', '/works/w1', null);
    expect(req.body).toEqual({ version: 3 });
    expect(d.url).toBe('/works');
    d.drain();
  });

  it('版本過期時載入最新內容並請使用者再看一次', async () => {
    await open();
    await d.click('刪除');
    await d.click('刪除工作');
    await d.fail('DELETE', '/works/w1', 'VERSION_CONFLICT', 409);
    await replyLoad({ version: 9, title: '新標題' });
    expect(d.alerts[0]).toContain('已載入最新內容');
    expect(d.el.querySelector('h1')!.textContent).toBe('新標題');
  });

  it('展開已取消的日期與原因', async () => {
    await open();
    await d.click('看已取消的日期');
    const req = await d.reply(
      'GET',
      '/works/w1/schedule',
      page([
        planned('2026-12-28', { state: 'CANCELLED', cancelReason: 'WORK_COMPLETED' }),
        planned('2026-12-29', { state: 'CANCELLED', cancelReason: 'USER_REMOVED' }),
      ]),
    );
    expect(req.params.get('state')).toBe('CANCELLED');
    expect(d.el.querySelector('.history')!.textContent).toMatch(
      /2026-12-28\s*完成工作時取消\s*2026-12-29\s*調整排程時取消/,
    );
    await d.click('收起已取消的日期');
    expect(d.el.querySelector('.history')).toBeNull();
  });

  it('工作紀錄：累計時數、連到當天、可載入更早的', async () => {
    await d.open('/works/w1');
    await replyRecords([record('r1', { content: '第一行\n第二行' })], {
      total: 21,
      totalHours: 30.5,
    });
    await d.reply('GET', '/work-types', page([]));
    await d.reply('GET', '/works/w1', work('w1'));
    await d.reply('GET', '/works/w1/schedule', page([]));
    await d.reply('GET', '/holiday-calendar/holidays', holidays(2026));
    expect(d.text).toContain('累計 30.5 小時');
    expect(d.el.querySelector('.records a[href="/daily?date=2026-12-23"]')).not.toBeNull();
    expect(d.el.querySelector('a[href="/daily?work=w1"]')).not.toBeNull();
    await d.click('看更早的紀錄');
    const req = await replyRecords([record('r2')], { page: 2, total: 21, totalHours: 30.5 });
    expect(req.params.get('page')).toBe('2');
    expect(d.el.querySelectorAll('.records li')).toHaveLength(2);
  });

  it('紀錄載入失敗時，其他內容照常顯示', async () => {
    await d.open('/works/w1');
    await d.fail('GET', '/works/w1/daily-records', 'INTERNAL_ERROR', 500);
    await d.reply('GET', '/work-types', page([]));
    await d.reply('GET', '/works/w1', work('w1'));
    await d.reply('GET', '/works/w1/schedule', page([]));
    await d.reply('GET', '/holiday-calendar/holidays', holidays(2026));
    expect(d.text).toContain('工作 w1');
    await d.click('重新載入紀錄');
    await replyRecords();
    expect(d.text).toContain('還沒有紀錄');
  });

  it('假日載入失敗時仍看得到排程，可以重試', async () => {
    await d.open('/works/w1');
    await replyLoad();
    await d.fail('GET', '/holiday-calendar/holidays', 'INTERNAL_ERROR', 500);
    expect(d.el.querySelectorAll('.cell.on')).toHaveLength(5);
    await d.click('重新載入假日');
    await d.reply('GET', '/holiday-calendar/holidays', holidays(2026));
    expect(d.alerts).toEqual([]);
  });

  it('工作不存在', async () => {
    await d.open('/works/w1');
    await d.fail('GET', '/works/w1/daily-records', 'WORK_NOT_FOUND', 404);
    await d.reply('GET', '/work-types', page([]));
    await d.fail('GET', '/works/w1', 'WORK_NOT_FOUND', 404);
    expect(d.alerts).toEqual(['訊息 WORK_NOT_FOUND']);
  });
});
