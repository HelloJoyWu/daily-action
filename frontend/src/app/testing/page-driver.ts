import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../app.routes';

const API = '/api/v1.1';

/** 以真正的路由開啟頁面，並逐一回應後端請求 */
export class PageDriver {
  readonly http: HttpTestingController;
  private harness!: RouterTestingHarness;

  constructor() {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes, withComponentInputBinding()),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    this.http = TestBed.inject(HttpTestingController);
  }

  async open(url: string): Promise<void> {
    this.harness = await RouterTestingHarness.create(url);
  }

  get el(): HTMLElement {
    return this.harness.routeNativeElement!;
  }

  get url(): string {
    return TestBed.inject(Router).url;
  }

  get text(): string {
    return this.el.textContent!.replace(/\s+/g, ' ');
  }

  get alerts(): string[] {
    return [...this.el.querySelectorAll('[role=alert]')].map((a) => a.textContent!.trim());
  }

  async settle(): Promise<void> {
    await this.harness.fixture.whenStable();
    this.harness.detectChanges();
    await this.harness.fixture.whenStable();
  }

  async reply(method: string, path: string, body: object | null) {
    const req = this.http.expectOne((r) => r.method === method && r.url === API + path);
    req.flush(body);
    await this.settle();
    return req.request;
  }

  async fail(method: string, path: string, code: string, status: number, details?: object) {
    this.http
      .expectOne((r) => r.method === method && r.url === API + path)
      .flush({ code, message: `訊息 ${code}`, details }, { status, statusText: 'x' });
    await this.settle();
  }

  /** 忽略離開頁面後，下一頁發出的請求 */
  drain(): void {
    this.http.match(() => true);
  }

  button(label: string): HTMLButtonElement {
    const found = [...this.el.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === label,
    );
    if (!found) throw new Error(`找不到按鈕：${label}`);
    return found;
  }

  async click(label: string): Promise<void> {
    this.button(label).click();
    await this.settle();
  }

  cell(date: string): HTMLElement {
    return this.el.querySelector<HTMLElement>(`[data-date="${date}"]`)!;
  }

  async type(selector: string, value: string): Promise<void> {
    const input = this.el.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await this.settle();
  }
}

/** 固定「現在」；只替換 Date，不影響計時器 */
export function freezeToday(date: string): void {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${date}T04:00:00Z`) });
}

/** jsdom 沒有實作 <dialog> 的開關 */
export function stubDialog(): void {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
}
