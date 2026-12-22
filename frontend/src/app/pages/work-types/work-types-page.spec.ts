import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WorkTypesPage } from './work-types-page';

const URL = '/api/v1.1/work-types';
const type = (id: string, name: string, color = '#1E88E5') => ({
  id,
  name,
  color,
  createdAt: '',
  updatedAt: '',
});

describe('WorkTypesPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<WorkTypesPage>;
  let el: HTMLElement;

  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const flushList = async (items: object[], total = items.length, page = 1) => {
    http
      .expectOne((r) => r.method === 'GET' && r.url === URL && r.params.get('page') === `${page}`)
      .flush({ items, page, pageSize: 100, total });
    await settle();
  };
  const button = (label: string) => {
    const found = [...el.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label,
    );
    if (!found) throw new Error(`找不到按鈕：${label}`);
    return found;
  };
  const click = async (label: string) => {
    button(label).click();
    await settle();
  };
  const type_ = async (selector: string, value: string) => {
    const input = el.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const fail = async (method: string, code: string, status: number) => {
    http
      .expectOne((r) => r.method === method)
      .flush({ code, message: `後端訊息 ${code}` }, { status, statusText: 'x' });
    await settle();
  };
  const alerts = () => [...el.querySelectorAll('[role=alert]')].map((a) => a.textContent?.trim());

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(WorkTypesPage);
    el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
    el.remove();
  });

  it('列出類型；沒有資料時說明下一步', async () => {
    await flushList([]);
    expect(el.textContent).toContain('還沒有工作類型');
  });

  it('超過一頁時全部讀完', async () => {
    const many = Array.from({ length: 100 }, (_, i) => type(`${i}`, `T${i}`));
    await flushList(many, 101);
    await flushList([type('x', 'LAST')], 101, 2);
    expect(el.querySelectorAll('li')).toHaveLength(101);
  });

  it('載入失敗可重試', async () => {
    http.expectOne((r) => r.url === URL).error(new ProgressEvent('error'));
    await settle();
    expect(alerts()[0]).toContain('無法連線到後端 API');
    await click('重新載入');
    await flushList([type('1', 'ECN')]);
    expect(alerts()).toEqual([]);
    expect(el.querySelector('.name')?.textContent).toBe('ECN');
  });

  it('新增成功後清空名稱並重新載入', async () => {
    await flushList([]);
    await type_('#new-name', 'ECN');
    await click('新增類型');
    const req = http.expectOne((r) => r.method === 'POST');
    expect(req.request.body).toEqual({ name: 'ECN', color: '#12604a' });
    expect(button('新增類型').disabled).toBe(true);
    req.flush(type('1', 'ECN'));
    await settle();
    await flushList([type('1', 'ECN')]);
    expect(el.querySelector<HTMLInputElement>('#new-name')!.value).toBe('');
    expect(el.querySelector('[role=status]')?.textContent).toContain('已新增「ECN」');
  });

  it.each([
    ['   ', '請輸入名稱'],
    ['😀'.repeat(51), '最多 50 個字，目前 51 個字'],
  ])('名稱不合規時不送出（%#）', async (value, message) => {
    await flushList([]);
    await type_('#new-name', value);
    await click('新增類型');
    expect(alerts()[0]).toContain(message);
    expect(document.activeElement?.id).toBe('new-name');
  });

  it('同名時在欄位旁說明，保留輸入；修改後清除錯誤', async () => {
    await flushList([type('1', 'ECN')]);
    await type_('#new-name', 'ecn');
    await click('新增類型');
    await fail('POST', 'WORK_TYPE_NAME_CONFLICT', 409);
    expect(alerts()).toEqual(['已經有「ecn」了，大小寫不同也算同名。']);
    const input = el.querySelector<HTMLInputElement>('#new-name')!;
    expect(input.value).toBe('ecn');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    await type_('#new-name', 'ecn2');
    expect(alerts()).toEqual([]);
  });

  it('修改名稱與顏色', async () => {
    await flushList([type('1', 'ECN')]);
    await click('修改 ECN');
    expect(document.activeElement?.id).toBe('name-1');
    await type_('#name-1', 'ECR');
    await click('儲存');
    const req = http.expectOne((r) => r.method === 'PATCH');
    expect(req.request.url).toBe(`${URL}/1`);
    expect(req.request.body).toEqual({ name: 'ECR', color: '#1e88e5' });
    req.flush(type('1', 'ECR'));
    await settle();
    await flushList([type('1', 'ECR')]);
    expect(el.querySelector('.name')?.textContent).toBe('ECR');
  });

  it('刪除要先確認；選保留就不刪', async () => {
    await flushList([type('1', 'ECN')]);
    await click('刪除 ECN');
    expect(el.textContent).toContain('無法復原');
    await click('保留');
    await click('刪除 ECN');
    await click('確定刪除 ECN');
    http.expectOne((r) => r.method === 'DELETE' && r.url === `${URL}/1`).flush(null);
    await settle();
    await flushList([]);
    expect(el.textContent).toContain('還沒有工作類型');
  });

  it('使用中無法刪除時，在該列說明原因', async () => {
    await flushList([type('1', 'ECN'), type('2', 'RFQ')]);
    await click('刪除 RFQ');
    await click('確定刪除 RFQ');
    await fail('DELETE', 'WORK_TYPE_IN_USE', 409);
    expect(el.querySelectorAll('li')[1].textContent).toContain('已有工作使用這個類型，無法刪除');
    expect(el.querySelectorAll('li')[0].querySelector('[role=alert]')).toBeNull();
  });

  it('已被別處刪除時更新清單', async () => {
    await flushList([type('1', 'ECN')]);
    await click('修改 ECN');
    await click('儲存');
    await fail('PATCH', 'WORK_TYPE_NOT_FOUND', 404);
    await flushList([]);
    expect(alerts()).toEqual(['這個工作類型已經被刪除，清單已更新。']);
  });
});
