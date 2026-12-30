import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { App } from './app';
import { routes } from './app.routes';
import { Account, accountInterceptor } from './core/account';
import { ApiService } from './core/api.service';
import { Profile } from './core/profile';

describe('App 外框與路由', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter(routes), provideHttpClient(), provideHttpClientTesting()],
    });
  });

  it('顯示主選單；頭像打開後有設定與系統狀態', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect([...el.querySelectorAll('nav a')].map((a) => a.textContent)).toEqual([
      '月曆',
      '工作',
      '每日紀錄',
      '工作類型',
    ]);
    const toggle = el.querySelector<HTMLButtonElement>('app-user-menu button')!;
    expect(toggle.getAttribute('aria-label')).toBe('選單');
    expect(el.querySelector('.menu')).toBeNull();
    toggle.click();
    await fixture.whenStable();
    expect([...el.querySelectorAll('.menu a')].map((a) => a.textContent!.trim())).toEqual([
      '設定',
      '系統狀態',
    ]);
    // 點其他地方、按 Esc 都會關閉
    document.body.click();
    await fixture.whenStable();
    expect(el.querySelector('.menu')).toBeNull();
    toggle.click();
    await fixture.whenStable();
    toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(el.querySelector('.menu')).toBeNull();
  });

  it('沒有登入關卡時不顯示登出', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
  });

  describe('有登入', () => {
    beforeEach(() => {
      localStorage.clear();
      document.cookie = 'worklog_user=amy; Path=/';
    });
    afterEach(() => {
      localStorage.clear();
      document.cookie = 'worklog_user=; Path=/; Max-Age=0';
    });
    const open = async () => {
      const fixture = TestBed.createComponent(App);
      await fixture.whenStable();
      const el = fixture.nativeElement as HTMLElement;
      const text = async (selector: string) => {
        await fixture.whenStable();
        return el.querySelector(selector)?.textContent?.trim();
      };
      el.querySelector<HTMLButtonElement>('.avatar')!.click();
      return { el, text, http: TestBed.inject(HttpTestingController) };
    };

    it('頭像是名稱的第一個字，選單有名稱與代碼，並用表單登出', async () => {
      const { el, text, http } = await open();
      expect(await text('.avatar')).toBe('A');
      expect(await text('.who strong')).toBe('amy');
      expect(await text('.code')).toBeUndefined();
      http.expectOne('/api/v1.1/profile').flush({ displayName: '👩‍💻小喬', avatar: null });
      expect(await text('.avatar')).toBe('👩‍💻');
      expect(await text('.who strong')).toBe('👩‍💻小喬');
      expect(await text('.code')).toBe('amy');
      const form = el.querySelector<HTMLFormElement>('.menu form')!;
      expect([form.getAttribute('action'), form.method]).toEqual(['/logout', 'post']);
    });

    it('下次開啟先顯示上次的名稱；別的使用者不會看到', async () => {
      localStorage.setItem('worklog.profile.amy', '{"displayName":"小喬"}');
      localStorage.setItem('worklog.profile.ben', '{"displayName":"阿班"}');
      expect(await (await open()).text('.who strong')).toBe('小喬');
    });

    it('有選頭像時顯示圖片；沒有這張圖就用文字；記錄損壞也能開啟', async () => {
      localStorage.setItem('worklog.profile.amy', '{');
      const { el, text, http } = await open();
      expect(await text('.avatar')).toBe('A');
      http.expectOne('/api/v1.1/profile').flush({ displayName: null, avatar: 'bun' });
      expect(await text('.avatar')).toBe('');
      expect(el.querySelector('.avatar img')!.getAttribute('src')).toBe('/avatars/bun.webp');
      TestBed.inject(Profile).load();
      http.expectOne('/api/v1.1/profile').flush({ displayName: null, avatar: 'gone' });
      expect(await text('.avatar')).toBe('A');
    });

    it('讀不到名稱時顯示代碼，其他功能不受影響', async () => {
      const { text, http } = await open();
      http
        .expectOne('/api/v1.1/profile')
        .flush({ code: 'NOT_FOUND', message: 'x' }, { status: 404, statusText: 'x' });
      expect(await text('.who strong')).toBe('amy');
    });
  });

  it('未知網址導到月曆', async () => {
    const harness = await RouterTestingHarness.create('/nope');
    TestBed.inject(HttpTestingController).expectOne((r) => r.url === '/api/v1.1/calendar');
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toBe('月曆');
  });
});

describe('同一個瀏覽器換人登入', () => {
  const loginAs = (code: string) => (document.cookie = `worklog_user=${code}; Path=/`);
  const logout = () => (document.cookie = 'worklog_user=; Path=/; Max-Age=0');

  const setup = async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([accountInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const alert = async () => {
      await fixture.whenStable();
      return el.querySelector('[role=alert]')?.textContent?.trim() ?? null;
    };
    return { el, alert, http: TestBed.inject(HttpTestingController) };
  };

  afterEach(logout);

  it('請求一直帶著開啟分頁時的代碼，不會跟著換成別人', async () => {
    loginAs('amy');
    const { http } = await setup();
    loginAs('ben');
    TestBed.inject(HttpClient).post('/api/v1.1/daily-records', {}).subscribe();
    const req = http.expectOne('/api/v1.1/daily-records');
    expect(req.request.headers.get('X-Worklog-User')).toBe('amy');
    expect(TestBed.inject(ApiService).calendarExportUrl('2026-12', 'amy')).toBe(
      '/api/v1.1/calendar/export?month=2026-12&worklogUser=amy',
    );
  });

  it.each([
    [409, 'ACCOUNT_CHANGED', '這個分頁是 amy 的，但瀏覽器已經換人登入。'],
    [401, 'LOGIN_REQUIRED', 'amy 的登入已失效。'],
  ])('關卡回 %i %s 時顯示提示', async (status, code, text) => {
    loginAs('amy');
    const { http, alert } = await setup();
    expect(await alert()).toBeNull();
    TestBed.inject(HttpClient)
      .post('/api/v1.1/daily-records', {})
      .subscribe({ error: () => undefined });
    http
      .expectOne('/api/v1.1/daily-records')
      .flush({ code, message: 'x' }, { status, statusText: 'x' });
    expect(await alert()).toContain(text);
  });

  it('切回分頁時就提示，不必等到儲存；沒換人則不提示', async () => {
    loginAs('amy');
    const { alert } = await setup();
    window.dispatchEvent(new Event('focus'));
    expect(await alert()).toBeNull();
    loginAs('ben');
    window.dispatchEvent(new Event('focus'));
    expect(await alert()).toContain('已經換人登入');
  });

  it('登出後切回舊分頁，提示登入已失效', async () => {
    loginAs('amy');
    const { alert } = await setup();
    logout();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await alert()).toContain('登入已失效');
  });

  it('自己電腦上沒有登入：不帶代碼、不提示、下載網址不變', async () => {
    const { http, alert } = await setup();
    TestBed.inject(HttpClient).get('/api/v1.1/works').subscribe();
    const req = http.expectOne('/api/v1.1/works');
    expect(req.request.headers.has('X-Worklog-User')).toBe(false);
    window.dispatchEvent(new Event('focus'));
    expect(await alert()).toBeNull();
    expect(TestBed.inject(Account).check()).toBe(true);
    expect(TestBed.inject(ApiService).calendarExportUrl('2026-12', null)).toBe(
      '/api/v1.1/calendar/export?month=2026-12',
    );
  });
});
