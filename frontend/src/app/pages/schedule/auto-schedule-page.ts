import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError, toApiError } from '../../core/api-error';
import { ApiService, SchedulePreview, Work } from '../../core/api.service';
import { HolidayYears } from '../../core/holiday-years';
import { initialMonth, listDates, taiwanToday } from '../../core/taiwan-date';
import { DateMark, MonthCalendar } from '../../shared/month-calendar';
import { MAX_DAYS } from '../work-form/work-form';

@Component({
  selector: 'app-auto-schedule-page',
  imports: [RouterLink, MonthCalendar],
  providers: [HolidayYears],
  templateUrl: './auto-schedule-page.html',
  styleUrl: './schedule-page.scss',
})
export class AutoSchedulePage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  private readonly holidays = inject(HolidayYears);

  readonly id = input.required<string>();

  protected readonly today = taiwanToday();
  protected readonly work = signal<Work | null>(null);
  protected readonly start = signal('');
  protected readonly days = signal('');
  /** null 代表沒有可確認的預覽（還沒算、條件改過或計算失敗） */
  protected readonly preview = signal<SchedulePreview | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly inputError = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly month = signal(this.today.slice(0, 7));

  protected readonly marks = computed(() => {
    const marks = new Map<string, DateMark>();
    const p = this.preview();
    p?.retainedDates.forEach((d) => marks.set(d, { kind: 'keep', label: '保留' }));
    p?.dates.forEach((d) => marks.set(d, { kind: 'on', label: '排入' }));
    p?.cancelDates.forEach((c) =>
      marks.set(c.date, { kind: 'cancel', label: c.source === 'MANUAL' ? '取消（手動）' : '取消' }),
    );
    return marks;
  });
  protected readonly manualCancelled = computed(
    () => this.preview()?.cancelDates.filter((c) => c.source === 'MANUAL') ?? [],
  );

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.loadError.set(null);
    this.api.work(this.id()).subscribe({
      next: (work) => {
        this.work.set(work);
        if (work.status !== 'IN_PROGRESS') return;
        // 候選開始日已經過去時從今天排起，避免動到過去的日期
        const start = work.startDate;
        this.start.set(start && start > this.today ? start : this.today);
        this.days.set(String(work.estimatedDurationDays));
        this.runPreview();
      },
      error: (e: unknown) => this.loadError.set(toApiError(e).message),
    });
  }

  protected change(field: 'start' | 'days', event: Event): void {
    this[field].set((event.target as HTMLInputElement).value);
    this.preview.set(null);
    this.inputError.set(null);
    this.error.set(null);
    this.notice.set('條件改了，請重新預覽。');
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.runPreview();
  }

  protected text(dates: string[]): string {
    return listDates(dates, this.today);
  }

  protected cancelText(p: SchedulePreview): string {
    return this.text(p.cancelDates.map((c) => c.date));
  }

  protected save(p: SchedulePreview): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.api
      .saveSchedule(this.id(), {
        version: p.version,
        mode: 'AUTO',
        startDate: p.startDate,
        estimatedDurationDays: p.estimatedDurationDays,
        dates: p.dates.map((date) => ({ date })),
        calendarVersions: p.calendarVersions,
      })
      .subscribe({
        next: () => void this.router.navigate(['/works', this.id()]),
        error: (e: unknown) => {
          this.busy.set(false);
          this.handleSaveError(toApiError(e));
        },
      });
  }

  /** 資料在預覽後變動時，用最新資料重算一次，讓使用者重新確認 */
  private handleSaveError(error: ApiError): void {
    if (error.code === 'CALENDAR_CHANGED' || error.code === 'SCHEDULE_PREVIEW_MISMATCH') {
      this.holidays.refresh();
      this.runPreview('官方假日資料剛更新，已重新計算，請再確認一次。');
    } else if (error.code === 'VERSION_CONFLICT' || error.code === 'WORK_COMPLETED') {
      this.preview.set(null);
      this.api.work(this.id()).subscribe({
        next: (work) => {
          this.work.set(work);
          if (work.status === 'IN_PROGRESS') {
            this.runPreview('這項工作剛才在別的地方被改過，已重新計算，請再確認一次。');
          }
        },
        error: (e: unknown) => this.loadError.set(toApiError(e).message),
      });
    } else {
      this.error.set(error.message);
    }
  }

  private runPreview(notice: string | null = null): void {
    const work = this.work();
    if (!work || this.busy()) return;
    const start = this.start();
    const days = this.days().trim();
    this.preview.set(null);
    this.error.set(null);
    this.notice.set(null);
    if (!/^[1-9]\d{3}-\d\d-\d\d$/.test(start)) {
      this.inputError.set('請填開始日期。');
      return;
    }
    if (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > MAX_DAYS) {
      this.inputError.set(`天數請輸入 1～${MAX_DAYS} 的整數。`);
      return;
    }
    this.inputError.set(null);
    this.busy.set(true);
    this.api
      .previewSchedule(this.id(), {
        version: work.version,
        startDate: start,
        estimatedDurationDays: Number(days),
      })
      .subscribe({
        next: (preview) => {
          this.busy.set(false);
          // 計算期間條件又被改過，這份結果已經不適用
          if (this.start() !== start || this.days().trim() !== days) return;
          this.preview.set(preview);
          this.notice.set(notice);
          this.month.set(initialMonth(preview.dates, preview.startDate));
        },
        error: (e: unknown) => {
          this.busy.set(false);
          const error = toApiError(e);
          const years = error.details?.['missingYears'];
          if (error.code === 'HOLIDAY_DATA_INCOMPLETE' && Array.isArray(years)) {
            this.error.set(
              `會排到 ${years.join('、')} 年，但那年還沒有官方假日資料，所以不能自動排程。請先匯入假日資料，或改用手動調整。`,
            );
          } else if (error.code === 'VERSION_CONFLICT') {
            this.load();
          } else {
            this.error.set(error.message);
          }
        },
      });
  }
}
