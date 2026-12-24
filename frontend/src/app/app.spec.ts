import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { App } from './app';
import { routes } from './app.routes';
import { Account, accountInterceptor } from './core/account';
import { ApiService } from './core/api.service';

describe('App 外框與路由', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter(routes), provideHttpClient(), provideHttpClientTesting()],
    });
  });

  it('顯示主選單與今天日期', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect([...el.querySelectorAll('nav a')].map((a) => a.textContent)).toEqual([
      '月曆',
      '工作',
      '每日紀錄',
      '工作類型',
      '系統狀態',
    ]);
    expect(el.querySelector('time')?.textContent).toMatch(/^\d{4}-\d\d-\d\d$/);
  });

  it('沒有登入關卡時不顯示登出', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
  });

  it('有登入時顯示代碼，並用表單送出登出', async () => {
    document.cookie = 'worklog_user=amy; Path=/';
    try {
      const fixture = TestBed.createComponent(App);
      await fixture.whenStable();
      const form = (fixture.nativeElement as HTMLElement).querySelector('form')!;
      expect(form.textContent).toContain('amy');
      expect(form.getAttribute('action')).toBe('/logout');
      expect(form.method).toBe('post');
    } finally {
      document.cookie = 'worklog_user=; Path=/; Max-Age=0';
    }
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
