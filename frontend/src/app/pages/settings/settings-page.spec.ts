import { TestBed } from '@angular/core/testing';
import { calendarMonth, dayView, holidays, page } from '../../testing/fixtures';
import { PageDriver, freezeToday } from '../../testing/page-driver';

/** 2026-12-01 是週二 */
const TODAY = '2026-12-23';

describe('SettingsPage', () => {
  beforeEach(() => {
    freezeToday(TODAY);
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    document.cookie = 'worklog_user=; Path=/; Max-Age=0';
  });

  /** 每次都是全新的頁面，等同重新整理 */
  const reopen = async (url: string) => {
    TestBed.resetTestingModule();
    const d = new PageDriver();
    await d.open(url);
    return d;
  };
  const radio = (d: PageDriver, label: string) =>
    [...d.el.querySelectorAll('label')]
      .find((l) => l.textContent!.trim() === label)!
      .querySelector('input')!;
  const choose = async (d: PageDriver, label: string) => {
    radio(d, label).click();
    await d.settle();
  };
  const calendar = async () => {
    const d = await reopen('/calendar');
    await d.reply('GET', '/calendar', calendarMonth('2026-12', [], []));
    await d.reply('GET', '/daily-records', dayView(TODAY, []));
    await d.reply('GET', '/work-types', page([]));
    await d.reply('GET', '/works/unscheduled', page([]));
    await d.reply('GET', '/holiday-calendar/holidays', holidays(2026, {}));
    const heads = [...d.el.querySelectorAll('.weekdays span')];
    return {
      weekdays: heads.map((s) => s.textContent).join(''),
      off: heads
        .filter((s) => s.classList.contains('off'))
        .map((s) => s.textContent)
        .join(''),
      firstColumn: d.cell('2026-12-01').closest<HTMLElement>('.cell')!.style.gridColumnStart,
    };
  };
  const MONDAY = { weekdays: '一二三四五六日', off: '六日', firstColumn: '2' };
  const SUNDAY = { weekdays: '日一二三四五六', off: '日六', firstColumn: '3' };

  it('預設從星期一開始', async () => {
    expect(radio(await reopen('/settings'), '星期一').checked).toBe(true);
    expect(await calendar()).toEqual(MONDAY);
  });

  it('改成星期日：標題、週末顏色、第一天的位置都跟著改；重新整理後仍在，可以改回來', async () => {
    let d = await reopen('/settings');
    await choose(d, '星期日');
    expect(d.text).toContain('已儲存，月曆從星期日開始');
    expect(await calendar()).toEqual(SUNDAY);
    d = await reopen('/settings');
    expect(radio(d, '星期日').checked).toBe(true);
    await choose(d, '星期一');
    expect(await calendar()).toEqual(MONDAY);
  });

  it('同一個瀏覽器的不同使用者各自設定', async () => {
    document.cookie = 'worklog_user=amy; Path=/';
    await choose(await reopen('/settings'), '星期日');
    document.cookie = 'worklog_user=ben; Path=/';
    expect(await calendar()).toEqual(MONDAY);
    document.cookie = 'worklog_user=amy; Path=/';
    expect(await calendar()).toEqual(SUNDAY);
  });

  describe('名稱', () => {
    const openAs = async (displayName: string | null) => {
      document.cookie = 'worklog_user=amy; Path=/';
      const d = await reopen('/settings');
      await d.reply('GET', '/profile', { displayName, avatar: null });
      return d;
    };
    const field = (d: PageDriver) => d.el.querySelector<HTMLInputElement>('#display-name')!;

    it('可以修改與清除', async () => {
      const d = await openAs('小喬');
      expect(field(d).value).toBe('小喬');
      await d.type('#display-name', '  喬喬 ');
      await d.click('儲存');
      let sent = await d.reply('PATCH', '/profile', { displayName: '喬喬', avatar: null });
      expect(sent.body).toEqual({ displayName: '喬喬' });
      expect(d.text).toContain('已儲存');
      await d.type('#display-name', '');
      await d.click('儲存');
      sent = await d.reply('PATCH', '/profile', { displayName: null, avatar: null });
      expect(sent.body).toEqual({ displayName: null });
      expect(d.text).toContain('改為顯示使用者代碼');
    });

    it('頭像：選了就儲存，只送頭像；失敗時維持原本的；可以改回文字', async () => {
      const d = await openAs('小喬');
      const pressed = () =>
        d.el.querySelector('.avatars [aria-pressed=true]')!.getAttribute('aria-label');
      expect(pressed()).toBe('文字');
      await d.click('丸子頭');
      const sent = await d.reply('PATCH', '/profile', { displayName: '小喬', avatar: 'bun' });
      expect(sent.body).toEqual({ avatar: 'bun' });
      expect(pressed()).toBe('丸子頭');
      await d.click('戴眼鏡');
      await d.fail('PATCH', '/profile', 'X', 500);
      expect(d.alerts).toEqual(['訊息 X']);
      expect(pressed()).toBe('丸子頭');
      await d.click('文字');
      const cleared = await d.reply('PATCH', '/profile', { displayName: '小喬', avatar: null });
      expect(cleared.body).toEqual({ avatar: null });
      expect(pressed()).toBe('文字');
    });

    it('太長不送出；失敗時保留輸入的內容', async () => {
      const d = await openAs(null);
      await d.type('#display-name', '字'.repeat(21));
      await d.click('儲存');
      expect(d.alerts).toEqual(['名稱最多 20 個字。']);
      d.http.expectNone((r) => r.method === 'PATCH');
      await d.type('#display-name', '😀'.repeat(20));
      await d.click('儲存');
      await d.fail('PATCH', '/profile', 'X', 500);
      expect(d.alerts).toEqual(['訊息 X']);
      expect(field(d).value).toBe('😀'.repeat(20));
    });

    it('沒有登入，或後端沒有這個功能時不顯示；讀取失敗可以重試', async () => {
      expect(field(await reopen('/settings'))).toBeNull();
      document.cookie = 'worklog_user=amy; Path=/';
      let d = await reopen('/settings');
      await d.fail('GET', '/profile', 'NOT_FOUND', 404);
      expect(field(d)).toBeNull();
      expect(d.alerts).toEqual([]);
      d = await reopen('/settings');
      await d.fail('GET', '/profile', 'X', 500);
      await d.click('重新載入');
      await d.reply('GET', '/profile', { displayName: null, avatar: null });
      expect(field(d)).not.toBeNull();
    });
  });

  it('瀏覽器禁止儲存時說明，不會壞掉', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const d = await reopen('/settings');
    await choose(d, '星期日');
    expect(d.text).toContain('不允許儲存設定');
    expect(radio(d, '星期日').checked).toBe(true);
  });
});
