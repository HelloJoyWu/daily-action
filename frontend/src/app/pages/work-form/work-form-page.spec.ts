import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { page, work, workType } from '../../testing/fixtures';

const API = '/api/v1.1';

describe('WorkFormPage', () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;

  const el = () => harness.routeNativeElement!;
  const field = <T extends HTMLElement = HTMLInputElement>(s: string) => el().querySelector<T>(s)!;
  const settle = async () => {
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  const expectReq = (method: string, path: string) =>
    http.expectOne((r) => r.method === method && r.url === API + path);
  const flush = async (method: string, path: string, body: object) => {
    const req = expectReq(method, path);
    req.flush(body);
    await settle();
    return req.request;
  };
  const types = () =>
    flush('GET', '/work-types', page([workType('t1', 'ECN'), workType('t2', 'RFQ')]));
  const openNew = async () => {
    harness = await RouterTestingHarness.create('/works/new');
    await types();
  };
  const openEdit = async (change = {}) => {
    harness = await RouterTestingHarness.create('/works/w1/edit');
    expectReq('GET', '/works/w1').flush(
      work('w1', { title: '修改 BOM', workTypeId: 't2', version: 4, ...change }),
    );
    await types();
  };
  const set = async (s: string, value: string, event = 'input') => {
    field(s).value = value;
    field(s).dispatchEvent(new Event(event));
    await settle();
  };
  const submit = async () => {
    field('button[type=submit]').click();
    await settle();
  };
  const alerts = () => [...el().querySelectorAll('[role=alert]')].map((a) => a.textContent!.trim());
  const fillValid = async () => {
    await set('#title', ' 修改 BOM ');
    await set('#type', 't2', 'change');
    field('#mode-UPDATE').click();
    await set('#days', '5');
  };
  const fail = async (method: string, path: string, code: string, status: number) => {
    expectReq(method, path).flush({ code, message: `訊息 ${code}` }, { status, statusText: 'x' });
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

  /** 離開表單後，清單頁會發出自己的請求 */
  const drainList = () => {
    for (const p of ['/works', '/works/unscheduled', '/work-types']) {
      http.expectOne((r) => r.url === API + p);
    }
  };
  const drain = () => http.match(() => true);
  const clickOnlySave = async () => {
    [...el().querySelectorAll('button')].find((b) => b.textContent!.trim() === '只儲存')!.click();
    await settle();
  };

  afterEach(() => http.verify());

  it('沒有工作類型時先引導去新增', async () => {
    harness = await RouterTestingHarness.create('/works/new');
    await flush('GET', '/work-types', page([]));
    expect(el().textContent).toContain('要先有工作類型');
    expect(el().querySelector('form')).toBeNull();
  });

  it('直接儲存空白表單：逐欄說明、不送出；修正後該欄錯誤消失', async () => {
    await openNew();
    await submit();
    expect(alerts()).toEqual([
      '請輸入工作名稱。',
      '請選擇工作類型。',
      '至少選一項。',
      '請輸入 1～65535 的整數。',
    ]);
    field('#mode-ADD').click();
    await settle();
    expect(alerts()).toHaveLength(3);
  });

  it('新增：送出正確內容後回到清單', async () => {
    await openNew();
    await fillValid();
    await set('#start', '2026-12-28');
    await submit();
    expect(field<HTMLButtonElement>('button[type=submit]').disabled).toBe(true);
    const req = await flush('POST', '/works', work('w9'));
    expect(req.body).toEqual({
      title: '修改 BOM',
      workTypeId: 't2',
      outputModes: ['UPDATE'],
      estimatedDurationDays: 5,
      startDate: '2026-12-28',
    });
    expect(TestBed.inject(Router).url).toBe('/works/w9/auto');
    drain();
  });

  it('只儲存：回到清單', async () => {
    await openNew();
    await fillValid();
    await clickOnlySave();
    await flush('POST', '/works', work('w9'));
    expect(TestBed.inject(Router).url).toBe('/works');
    drainList();
  });

  it('修改：帶入原值與 version，可清空開始日', async () => {
    await openEdit({ startDate: '2026-12-28', outputModes: ['ADD', 'UPDATE'] });
    expect(field('#title').value).toBe('修改 BOM');
    expect(field<HTMLSelectElement>('#type').value).toBe('t2');
    expect(field('#mode-ADD').checked && field('#mode-UPDATE').checked).toBe(true);
    expect(field('#start').value).toBe('2026-12-28');
    await set('#start', '');
    await submit();
    const req = await flush('PATCH', '/works/w1', work('w1'));
    expect(req.body).toMatchObject({ version: 4, title: '修改 BOM', startDate: null });
    expect(TestBed.inject(Router).url).toBe('/works/w1');
    drain();
  });

  it('版本衝突：保留輸入，選擇載入最新內容後可再存', async () => {
    await openEdit();
    await set('#title', '我的版本');
    await submit();
    await fail('PATCH', '/works/w1', 'VERSION_CONFLICT', 409);
    expect(alerts()[0]).toContain('在別的地方被改過');
    expect(field('#title').value).toBe('我的版本');
    [...el().querySelectorAll('button')].find((b) => b.textContent!.includes('載入最新'))!.click();
    expectReq('GET', '/works/w1').flush(work('w1', { title: '別人的版本', version: 5 }));
    await types();
    expect(field('#title').value).toBe('別人的版本');
    expect(alerts()).toEqual([]);
    await submit();
    expect((await flush('PATCH', '/works/w1', work('w1'))).body).toMatchObject({ version: 5 });
    drain();
  });

  it('類型剛被刪除：清掉選擇並更新選單，其他輸入保留', async () => {
    await openNew();
    await fillValid();
    await submit();
    await fail('POST', '/works', 'WORK_TYPE_NOT_FOUND', 404);
    await flush('GET', '/work-types', page([workType('t1', 'ECN')]));
    expect(alerts()).toEqual(['這個類型已經被刪除，請重新選擇。']);
    expect(field<HTMLSelectElement>('#type').value).toBe('');
    expect(field('#title').value).toBe(' 修改 BOM ');
  });

  it('其他錯誤顯示後端訊息，可以再送一次', async () => {
    await openNew();
    await fillValid();
    await submit();
    await fail('POST', '/works', 'TRANSACTION_RETRY_REQUIRED', 503);
    expect(alerts()).toEqual(['訊息 TRANSACTION_RETRY_REQUIRED']);
    await submit();
    await flush('POST', '/works', work('w9'));
    drain();
  });

  it('工作不存在時顯示錯誤，不出現空白表單', async () => {
    harness = await RouterTestingHarness.create('/works/w1/edit');
    expectReq('GET', '/work-types').flush(page([workType('t1', 'ECN')]));
    await fail('GET', '/works/w1', 'WORK_NOT_FOUND', 404);
    expect(alerts()).toEqual(['訊息 WORK_NOT_FOUND']);
    expect(el().querySelector('form')).toBeNull();
  });

  it('已完成的工作可以修改，並說明狀態不變', async () => {
    await openEdit({ status: 'COMPLETED' });
    expect(el().textContent).toContain('已經完成');
    expect(el().querySelector('form')).not.toBeNull();
  });
});
