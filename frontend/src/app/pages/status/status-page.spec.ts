import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { StatusPage } from './status-page';

describe('StatusPage', () => {
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [StatusPage],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('顯示後端狀態與缺資料年度', async () => {
    const fixture = TestBed.createComponent(StatusPage);
    fixture.detectChanges();

    http.expectOne('/api/v1.1/health').flush({
      status: 'ok',
      database: 'up',
      pendingMigrations: false,
      taiwanToday: '2026-10-23',
      apiVersion: 'v1.1',
    });
    http.expectOne('/api/v1.1/holiday-calendar/coverage?years=2026,2027').flush([
      {
        year: 2026,
        available: true,
        versionId: 'v1',
        sourceName: 's',
        fetchedAt: null,
        checksumSha256: 'x',
      },
      {
        year: 2027,
        available: false,
        versionId: null,
        sourceName: null,
        fetchedAt: null,
        checksumSha256: null,
      },
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('台灣今日');
    expect(text).toContain('2026-10-23');
    expect(text).toContain('已匯入完整資料');
    expect(text).toContain('缺資料');
  });

  it('後端無法連線時顯示錯誤', async () => {
    const fixture = TestBed.createComponent(StatusPage);
    fixture.detectChanges();
    http.expectOne('/api/v1.1/health').flush(null, { status: 0, statusText: 'Unknown Error' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('無法連線到後端 API');
  });
});
