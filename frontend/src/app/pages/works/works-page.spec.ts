import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { page, work, workType } from '../../testing/fixtures';

const API = '/api/v1.1';

describe('WorksPage', () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;

  const el = () => harness.routeNativeElement!;
  const text = () => el().textContent!.replace(/\s+/g, ' ');
  const settle = async () => {
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  const flush = async (path: string, body: object) => {
    const req = http.expectOne((r) => r.url === API + path);
    req.flush(body);
    await settle();
    return req.request;
  };
  const open = async (url: string, list: object, unscheduled: object = page([])) => {
    harness = await RouterTestingHarness.create(url);
    const request = await flush('/works', list);
    await flush('/works/unscheduled', unscheduled);
    await flush('/work-types', page([workType('t1', 'ECN'), workType('t2', 'RFQ')]));
    return request;
  };
  const choose = async (index: number, value: string) => {
    const select = el().querySelectorAll('select')[index];
    select.value = value;
    select.dispatchEvent(new Event('change'));
    await settle();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes, withComponentInputBinding()),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('顯示清單欄位；未排程另外列在上面', async () => {
    const unscheduled = work('b', { title: '整理附件' });
    await open(
      '/works',
      page([
        work('a', {
          title: '修改 BOM',
          outputModes: ['ADD', 'UPDATE'],
          hasSchedule: true,
          plannedDateCount: 3,
          firstPlannedDate: '2026-12-21',
          status: 'COMPLETED',
        }),
        unscheduled,
      ]),
      page([unscheduled]),
    );
    const rows = [...el().querySelectorAll('tbody tr')].map((r) =>
      [...r.children].map((c) => c.textContent!.trim()),
    );
    expect(rows).toEqual([
      ['修改 BOM', 'ECN', '新增、更新', '5 天', '3 天', '2026-12-21', '已完成'],
      ['整理附件', 'ECN', '新增', '5 天', '未排', '無', '進行中'],
    ]);
    expect(el().querySelector('.cards')!.textContent).toContain('整理附件');
    expect(text()).toContain('還沒排日期1 項');
  });

  it('沒有工作時引導新增，且不顯示未排程區', async () => {
    await open('/works', page([]));
    expect(text()).toContain('新增第一項工作');
    expect(text()).not.toContain('還沒排日期');
  });

  it('篩選寫進網址並回到第一頁；可清除', async () => {
    const first = await open('/works?page=2', page([work('a')], { page: 2, total: 21 }));
    expect(first.params.get('page')).toBe('2');
    await choose(0, 'COMPLETED');
    let req = await flush('/works', page([work('a')]));
    expect(TestBed.inject(Router).url).toBe('/works?status=COMPLETED');
    expect([req.params.get('page'), req.params.get('status')]).toEqual(['1', 'COMPLETED']);
    await choose(1, 't2');
    req = await flush('/works', page([]));
    expect(req.params.get('workTypeId')).toBe('t2');
    expect(text()).toContain('沒有符合條件的工作');
    [...el().querySelectorAll('a')].find((a) => a.textContent === '清除條件')!.click();
    await settle();
    await flush('/works', page([work('a')]));
    expect(TestBed.inject(Router).url).toBe('/works');
  });

  it('網址帶的條件會反映在選單；不認得的值忽略', async () => {
    const req = await open('/works?status=COMPLETED&type=t2&page=abc', page([]));
    expect(req.params.get('page')).toBe('1');
    expect([...el().querySelectorAll('select')].map((s) => s.value)).toEqual(['COMPLETED', 't2']);
  });

  it('快速切換篩選時只採用最後一次', async () => {
    await open('/works', page([]));
    await choose(0, 'COMPLETED');
    const old = http.expectOne((r) => r.url === `${API}/works`);
    await choose(0, 'IN_PROGRESS');
    expect(old.cancelled).toBe(true);
    await flush('/works', page([work('new')]));
    expect(text()).toContain('工作 new');
  });

  it('分頁', async () => {
    await open('/works', page([work('a')], { total: 41 }));
    expect(text()).toContain('第 1 頁，共 3 頁');
    expect(text()).not.toContain('上一頁');
    [...el().querySelectorAll('a')].find((a) => a.textContent === '下一頁')!.click();
    await settle();
    const req = await flush('/works', page([work('b')], { page: 2, total: 41 }));
    expect(req.params.get('page')).toBe('2');
    expect(text()).toContain('上一頁');
  });

  it('頁數超過範圍時可回第一頁', async () => {
    await open('/works?page=9', page([], { page: 9, total: 3 }));
    expect(text()).toContain('回第一頁');
  });

  it('未排程太多時先顯示一部分，可展開', async () => {
    const six = Array.from({ length: 6 }, (_, i) => work(`${i}`));
    await open('/works', page([work('a')]), page(six, { pageSize: 6, total: 7 }));
    [...el().querySelectorAll('button')]
      .find((b) => b.textContent!.includes('顯示全部 7 項'))!
      .click();
    const req = await flush(
      '/works/unscheduled',
      page([...six, work('7')], { pageSize: 100, total: 7 }),
    );
    expect(req.params.get('pageSize')).toBe('100');
    expect(el().querySelectorAll('.cards li')).toHaveLength(7);
  });

  it('載入失敗可重試', async () => {
    harness = await RouterTestingHarness.create('/works');
    for (const p of ['/works', '/works/unscheduled', '/work-types']) {
      http.expectOne((r) => r.url === API + p).error(new ProgressEvent('error'));
    }
    await settle();
    expect(text()).toContain('無法連線到後端 API');
    el().querySelector('button')!.click();
    await flush('/works', page([work('a')]));
    await flush('/works/unscheduled', page([]));
    await flush('/work-types', page([]));
    expect(el().querySelector('[role=alert]')).toBeNull();
    expect(text()).toContain('工作 a');
  });
});
