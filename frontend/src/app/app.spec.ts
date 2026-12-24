import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { App } from './app';
import { routes } from './app.routes';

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

  it('沒有登入關卡時不顯示登出；有登入時顯示代碼，並用表單送出登出', async () => {
    const before = TestBed.createComponent(App);
    await before.whenStable();
    expect(before.nativeElement.querySelector('form')).toBeNull();

    document.cookie = 'worklog_user=amy; Path=/';
    try {
      const after = TestBed.createComponent(App);
      await after.whenStable();
      const form = (after.nativeElement as HTMLElement).querySelector('form')!;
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
