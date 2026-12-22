import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { map, switchMap } from 'rxjs';
import { toApiError } from '../../core/api-error';
import { ApiService, Work } from '../../core/api.service';
import { HolidayYears } from '../../core/holiday-years';
import { initialMonth, isWeekend, listDates, taiwanToday, yearOf } from '../../core/taiwan-date';
import { DateMark, MonthCalendar } from '../../shared/month-calendar';

@Component({
  selector: 'app-manual-schedule-page',
  imports: [RouterLink, MonthCalendar],
  providers: [HolidayYears],
  templateUrl: './manual-schedule-page.html',
  styleUrl: './schedule-page.scss',
})
export class ManualSchedulePage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  private readonly holidays = inject(HolidayYears);

  readonly id = input.required<string>();

  protected readonly today = taiwanToday();
  protected readonly work = signal<Work | null>(null);
  /** 目前已儲存的有效日期 */
  protected readonly saved = signal<ReadonlySet<string>>(new Set());
  protected readonly picked = signal<ReadonlySet<string>>(new Set());
  protected readonly offConfirmed = signal(false);
  protected readonly unverifiedConfirmed = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly busy = signal(false);
  protected readonly month = signal(this.today.slice(0, 7));

  protected readonly marks = computed(
    () =>
      new Map<string, DateMark>([...this.picked()].map((d) => [d, { kind: 'on', label: '已選' }])),
  );
  protected readonly added = computed(() =>
    [...this.picked()].filter((d) => !this.saved().has(d)).sort(),
  );
  protected readonly removed = computed(() =>
    [...this.saved()].filter((d) => !this.picked().has(d)).sort(),
  );
  /** 新加入的週末或官方假日；已儲存的日期不用再確認 */
  protected readonly off = computed(() =>
    this.added().filter((d) => isWeekend(d) || this.holidays.notes().has(d)),
  );
  protected readonly unverified = computed(() =>
    this.added().filter((d) => this.holidays.get(yearOf(d))?.versionId === null),
  );
  /** 假日資料重新載入期間無法判斷是否需要確認 */
  protected readonly checking = computed(() =>
    this.added().some((d) => !this.holidays.get(yearOf(d))),
  );
  /** 不能儲存的原因；null 代表可以儲存 */
  protected readonly blocked = computed(() => {
    if (!this.added().length && !this.removed().length) return '日期沒有變更。';
    if (this.checking()) return '正在核對假日資料…';
    if (
      (this.off().length && !this.offConfirmed()) ||
      (this.unverified().length && !this.unverifiedConfirmed())
    ) {
      return '勾選上面的確認，才能儲存。';
    }
    return null;
  });

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.loadError.set(null);
    const id = this.id();
    this.api
      .work(id)
      .pipe(
        switchMap((work) =>
          this.api.plannedDates(id, 'ACTIVE').pipe(map((active) => ({ work, active }))),
        ),
      )
      .subscribe({
        next: ({ work, active }) => {
          const dates = active.map((p) => p.date);
          this.work.set(work);
          this.saved.set(new Set(dates));
          this.picked.set(new Set(dates));
          this.resetConfirmations();
          this.error.set(null);
          this.conflict.set(false);
          this.month.set(
            initialMonth(dates.length || !work.startDate ? dates : [work.startDate], this.today),
          );
        },
        error: (e: unknown) => this.loadError.set(toApiError(e).message),
      });
  }

  protected toggle(date: string): void {
    const next = new Set(this.picked());
    if (!next.delete(date)) {
      next.add(date);
      // 多了新的日期需要確認時，先前的勾選不能沿用
      if (!this.saved().has(date)) {
        if (isWeekend(date) || this.holidays.notes().has(date)) this.offConfirmed.set(false);
        if (this.holidays.get(yearOf(date))?.versionId === null) {
          this.unverifiedConfirmed.set(false);
        }
      }
    }
    this.picked.set(next);
  }

  protected text(dates: string[]): string {
    return dates.length ? listDates(dates, this.today) : '無';
  }

  protected checked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected save(work: Work): void {
    if (this.busy() || this.blocked()) return;
    const off = new Set(this.off());
    const unverified = new Set(this.unverified());
    const years = [...new Set(this.added().map(yearOf))];
    this.busy.set(true);
    this.error.set(null);
    this.api
      .saveSchedule(work.id, {
        version: work.version,
        mode: 'MANUAL',
        dates: [...this.picked()].sort().map((date) => ({
          date,
          ...(off.has(date) && { holidayOverride: true }),
          ...(unverified.has(date) && { unverifiedConfirmed: true }),
        })),
        // 使用者看到的假日版本；與後端目前版本不同時會被擋下
        calendarVersions: years.map((year) => ({
          year,
          versionId: this.holidays.get(year)?.versionId ?? null,
        })),
      })
      .subscribe({
        next: () => void this.router.navigate(['/works', work.id]),
        error: (e: unknown) => {
          this.busy.set(false);
          const error = toApiError(e);
          this.conflict.set(error.code === 'VERSION_CONFLICT');
          if (error.code === 'VERSION_CONFLICT') {
            this.error.set('這項工作剛才在別的地方被改過，所以沒有儲存。你選的日期還在畫面上。');
          } else if (error.code === 'CALENDAR_CHANGED') {
            this.holidays.refresh();
            this.resetConfirmations();
            this.error.set('官方假日資料剛更新，月曆已換成新的，請確認後再儲存。');
          } else {
            this.error.set(error.message);
          }
        },
      });
  }

  private resetConfirmations(): void {
    this.offConfirmed.set(false);
    this.unverifiedConfirmed.set(false);
  }
}
