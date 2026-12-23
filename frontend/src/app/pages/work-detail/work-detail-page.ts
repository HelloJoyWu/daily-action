import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Observable, forkJoin, map, switchMap } from 'rxjs';
import { toApiError } from '../../core/api-error';
import {
  ApiService,
  OUTPUT_MODE_LABEL,
  PlannedDate,
  WORK_STATUS_LABEL,
  Work,
  WorkRecords,
  WorkType,
} from '../../core/api.service';
import { HolidayYears } from '../../core/holiday-years';
import { initialMonth, listDates, taiwanToday } from '../../core/taiwan-date';
import { WorksReturn } from '../../core/works-return';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { DateMark, MonthCalendar } from '../../shared/month-calendar';

const CANCEL_REASON: Record<NonNullable<PlannedDate['cancelReason']>, string> = {
  WORK_COMPLETED: '完成工作時取消',
  USER_REMOVED: '調整排程時取消',
};

@Component({
  selector: 'app-work-detail-page',
  imports: [RouterLink, MonthCalendar, ConfirmDialog],
  providers: [HolidayYears],
  templateUrl: './work-detail-page.html',
  styleUrl: './work-detail-page.scss',
})
export class WorkDetailPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);

  readonly id = input.required<string>();

  protected readonly work = signal<Work | null>(null);
  protected readonly type = signal<WorkType | undefined>(undefined);
  protected readonly active = signal<PlannedDate[]>([]);
  /** null 代表沒有展開 */
  protected readonly cancelled = signal<PlannedDate[] | null>(null);
  /** 已載入的工作紀錄；可往前載入更早的頁 */
  protected readonly records = signal<WorkRecords | null>(null);
  protected readonly recordsError = signal<string | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly dialog = signal<'complete' | 'delete' | null>(null);
  protected readonly busy = signal(false);
  protected readonly today = signal(taiwanToday());
  protected readonly month = signal(this.today().slice(0, 7));

  protected readonly backUrl = inject(Router).parseUrl(inject(WorksReturn).url);
  protected readonly statusLabel = WORK_STATUS_LABEL;
  protected readonly cancelReason = CANCEL_REASON;
  protected readonly modes = computed(() =>
    this.work()
      ?.outputModes.map((m) => OUTPUT_MODE_LABEL[m])
      .join('、'),
  );
  protected readonly marks = computed(
    () =>
      new Map<string, DateMark>(
        this.active().map((p) => [
          p.date,
          { kind: 'on', label: p.source === 'AUTO' ? '自動' : '手動' },
        ]),
      ),
  );
  /** 標示完成時會被取消的日期（今天保留） */
  protected readonly future = computed(() =>
    this.active()
      .map((p) => p.date)
      .filter((d) => d > this.today()),
  );
  protected readonly futureText = computed(() => listDates(this.future(), this.today()));

  ngOnInit(): void {
    this.load(true);
  }

  protected load(resetMonth = false): void {
    this.loadError.set(null);
    this.cancelled.set(null);
    const id = this.id();
    this.loadRecords(1);
    forkJoin({
      // 先讀工作再讀排程：若中間有人修改，之後送出的版本會過期而被擋下，不會誤用
      main: this.api
        .work(id)
        .pipe(
          switchMap((work) =>
            this.api.plannedDates(id, 'ACTIVE').pipe(map((active) => ({ work, active }))),
          ),
        ),
      types: this.api.workTypes(),
    }).subscribe({
      next: ({ main, types }) => {
        this.today.set(taiwanToday());
        this.work.set(main.work);
        this.active.set(main.active);
        this.type.set(types.find((t) => t.id === main.work.workTypeId));
        if (resetMonth) {
          this.month.set(
            initialMonth(
              main.active.map((p) => p.date),
              this.today(),
            ),
          );
        }
      },
      error: (e: unknown) => this.loadError.set(toApiError(e).message),
    });
  }

  protected loadRecords(page: number): void {
    this.recordsError.set(null);
    this.api.workRecords(this.id(), page).subscribe({
      next: (next) =>
        this.records.update((old) =>
          page === 1 || !old ? next : { ...next, items: [...old.items, ...next.items] },
        ),
      error: (e: unknown) => this.recordsError.set(toApiError(e).message),
    });
  }

  protected open(dialog: 'complete' | 'delete'): void {
    // 頁面可能開到隔天，確認內容要以現在的日期為準
    this.today.set(taiwanToday());
    this.actionError.set(null);
    this.dialog.set(dialog);
  }

  protected setStatus(work: Work, status: Work['status']): void {
    this.run(this.api.setWorkStatus(work.id, work.version, status), () => this.load());
  }

  protected remove(work: Work): void {
    this.run(
      this.api.deleteWork(work.id, work.version),
      () => void this.router.navigateByUrl(this.backUrl),
    );
  }

  protected toggleCancelled(): void {
    if (this.cancelled()) {
      this.cancelled.set(null);
      return;
    }
    this.api.plannedDates(this.id(), 'CANCELLED').subscribe({
      next: (rows) => this.cancelled.set(rows),
      error: (e: unknown) => this.actionError.set(toApiError(e).message),
    });
  }

  private run(request: Observable<unknown>, onSuccess: () => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.actionError.set(null);
    request.subscribe({
      next: () => {
        this.busy.set(false);
        this.dialog.set(null);
        onSuccess();
      },
      error: (e: unknown) => {
        const error = toApiError(e);
        this.busy.set(false);
        this.dialog.set(null);
        if (error.code === 'VERSION_CONFLICT') {
          this.actionError.set(
            '這項工作剛才在別的地方被改過，已載入最新內容，請看過後再操作一次。',
          );
          this.load();
        } else {
          this.actionError.set(error.message);
        }
      },
    });
  }
}
