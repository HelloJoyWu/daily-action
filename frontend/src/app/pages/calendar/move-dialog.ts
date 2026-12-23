import { Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { toApiError } from '../../core/api-error';
import { ApiService, Work } from '../../core/api.service';
import { HolidayYears } from '../../core/holiday-years';
import { MIN_DATE, isValidDate, isWeekend, weekdayLabel, yearOf } from '../../core/taiwan-date';
import { ConfirmDialog } from '../../shared/confirm-dialog';

/** 把工作的一個排程日期從 from 改到 to；from 為 null 代表新增一天 */
export interface Move {
  work: Pick<Work, 'id' | 'title' | 'version'>;
  from: string | null;
  /** null 代表還沒選日期 */
  to: string | null;
}

export interface MoveResult {
  to: string;
  /** 工作在別處被改過，沒有儲存 */
  conflict: boolean;
}

/** 確認後才寫入；假日與未驗證日期在這裡說明並取得同意 */
@Component({
  selector: 'app-move-dialog',
  imports: [ConfirmDialog],
  template: `
    <app-confirm-dialog
      [heading]="(move().from ? '改到別天：' : '排到某天：') + move().work.title"
      [confirmLabel]="needsConsent() ? '我確定要排在這天' : '儲存'"
      dismissLabel="取消"
      [busy]="busy() || !ready()"
      (confirmed)="save()"
      (dismissed)="dismissed.emit()"
    >
      <div class="body">
        @if (move().from; as from) {
          <p>原本排在 {{ from }} {{ weekday(from) }}</p>
        }
        <label for="move-to">{{ move().from ? '改到' : '排到' }}</label>
        <div class="row">
          <input
            id="move-to"
            class="field"
            type="date"
            [min]="minDate"
            max="9999-12-31"
            [value]="to() ?? ''"
            (input)="pick($event)"
          />
          @if (to(); as date) {
            <span>{{ weekday(date) }}</span>
          }
        </div>
        @if (problem(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
        @if (off(); as reason) {
          <p class="notice">這天是{{ reason }}。</p>
        }
        @if (unverified()) {
          <p class="notice">這一年沒有官方假日資料，無法確認這天是不是假日。</p>
        }
        @if (loadError(); as message) {
          <p class="error" role="alert">{{ message }}</p>
          <button type="button" class="btn start" (click)="load()">重新載入</button>
        }
        @if (error(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </div>
    </app-confirm-dialog>
  `,
  styles: `
    .body {
      display: flex;
      flex-direction: column;
      gap: 12px;
      margin-top: 16px;
    }

    p {
      margin: 0;
    }
  `,
})
export class MoveDialog implements OnInit {
  private readonly api = inject(ApiService);
  private readonly holidays = inject(HolidayYears);

  readonly move = input.required<Move>();
  readonly dismissed = output<void>();
  readonly finished = output<MoveResult>();

  protected readonly minDate = MIN_DATE;
  protected readonly weekday = weekdayLabel;
  protected readonly to = signal<string | null>(null);
  /** 該工作全部有效日期；儲存時整組送出 */
  private readonly dates = signal<string[] | null>(null);
  private readonly datesError = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);

  protected readonly loadError = computed(() => this.datesError() ?? this.holidays.error());
  private readonly calendar = computed(() => {
    const to = this.to();
    return to ? this.holidays.get(yearOf(to)) : undefined;
  });
  protected readonly problem = computed(() => {
    const to = this.to();
    if (!to) return null;
    if (to === this.move().from) return '和原本是同一天，請選別的日期。';
    return this.dates()?.includes(to) ? '這項工作在這天已經排了，請選別的日期。' : null;
  });
  /** 新日期不是工作日的原因 */
  protected readonly off = computed(() => {
    const to = this.to();
    if (!to || this.problem()) return null;
    const note = this.holidays.notes().get(to);
    if (note !== undefined) return note || (isWeekend(to) ? '週末' : '官方假日');
    return isWeekend(to) ? '週末' : null;
  });
  protected readonly unverified = computed(
    () => !this.problem() && this.calendar()?.versionId === null,
  );
  protected readonly needsConsent = computed(() => !!this.off() || this.unverified());
  /** 日期可用，而且排程與假日都已核對 */
  protected readonly ready = computed(
    () => !!this.to() && !this.problem() && !!this.dates() && !!this.calendar(),
  );

  ngOnInit(): void {
    this.to.set(this.move().to);
    this.load();
  }

  protected load(): void {
    this.datesError.set(null);
    const to = this.to();
    if (to) this.holidays.ensure(yearOf(to));
    this.api.plannedDates(this.move().work.id, 'ACTIVE').subscribe({
      next: (planned) => this.dates.set(planned.map((p) => p.date)),
      error: (e: unknown) => this.datesError.set(toApiError(e).message),
    });
  }

  protected pick(event: Event): void {
    const { value } = event.target as HTMLInputElement;
    this.error.set(null);
    this.to.set(isValidDate(value) ? value : null);
    if (this.to()) this.holidays.ensure(yearOf(value));
  }

  protected save(): void {
    const { work, from } = this.move();
    const [to, dates, calendar] = [this.to(), this.dates(), this.calendar()];
    if (this.busy() || !this.ready() || !to || !dates || !calendar) return;
    // 開啟月曆後排程已在別處改變；不送出，避免把別人的修改蓋掉
    if (from && !dates.includes(from)) {
      this.finished.emit({ to, conflict: true });
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    this.api
      .saveSchedule(work.id, {
        version: work.version,
        mode: 'MANUAL',
        dates: [
          ...dates.filter((d) => d !== from).map((date) => ({ date })),
          {
            date: to,
            ...(this.off() && { holidayOverride: true }),
            ...(this.unverified() && { unverifiedConfirmed: true }),
          },
        ],
        calendarVersions: [{ year: yearOf(to), versionId: calendar.versionId }],
      })
      .subscribe({
        next: () => this.finished.emit({ to, conflict: false }),
        error: (e: unknown) => {
          this.busy.set(false);
          const error = toApiError(e);
          if (error.code === 'VERSION_CONFLICT') {
            this.finished.emit({ to, conflict: true });
          } else if (error.code === 'CALENDAR_CHANGED') {
            this.holidays.refresh();
            this.error.set('官方假日資料剛更新，請看過上面的說明再儲存。');
          } else {
            this.error.set(error.message);
          }
        },
      });
  }
}
