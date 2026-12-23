import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  EMPTY,
  Observable,
  Subject,
  catchError,
  combineLatest,
  map,
  startWith,
  switchMap,
} from 'rxjs';
import { ApiError, toApiError } from '../../core/api-error';
import {
  ApiService,
  DailyRecordInput,
  DayView,
  Work,
  WorkSummary,
  WorkType,
} from '../../core/api.service';
import { MIN_DATE, addDays, isValidDate, weekdayLabel } from '../../core/taiwan-date';
import { Today } from '../../core/today';
import { RecordForm, WorkGroup } from './record-form';
import { RecordErrors, RecordValue, fromRecord } from './record-value';

type RecordItem = DayView['items'][number];

/** 目前展開的紀錄：修改中或確認刪除中 */
interface RowState {
  record: RecordItem;
  mode: 'edit' | 'delete';
  value: RecordValue;
  errors: RecordErrors;
  message: string | null;
  conflict: boolean;
}

const WORK_GONE = '這項工作已經被刪除。請改選別的工作，或直接儲存成不關聯工作。';

/** 欄位相關的後端錯誤顯示在欄位旁；其餘回傳 null */
function fieldErrors(error: ApiError): RecordErrors | null {
  switch (error.code) {
    case 'DAILY_HOURS_EXCEEDED': {
      const { date, recordedHours, remainingHours } = error.details ?? {};
      return {
        hours: remainingHours
          ? `${date} 已填 ${recordedHours} 小時，最多還能填 ${remainingHours} 小時。`
          : `${date} 已經填滿 24 小時。`,
      };
    }
    case 'FUTURE_DATE_NOT_ALLOWED':
      return { date: '不能填未來的日期。' };
    case 'WORK_NOT_FOUND':
      return { workId: WORK_GONE };
    default:
      return null;
  }
}

@Component({
  selector: 'app-daily-page',
  imports: [RouterLink, RecordForm],
  templateUrl: './daily-page.html',
  styleUrl: './daily-page.scss',
})
export class DailyPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly reload$ = new Subject<void>();
  private readonly newForm = viewChild<RecordForm>('newForm');
  private readonly todayService = inject(Today);

  protected readonly today = this.todayService.date;
  protected readonly date = signal(this.today());
  /** null 代表這一天還沒載入 */
  protected readonly day = signal<DayView | null>(null);
  protected readonly works = signal<Work[]>([]);
  protected readonly types = signal<WorkType[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly draft = signal<RecordValue>({ workId: '', date: '', hours: '', content: '' });
  protected readonly draftErrors = signal<RecordErrors>({});
  protected readonly createError = signal<string | null>(null);
  protected readonly row = signal<RowState | null>(null);
  protected readonly busy = signal(false);
  protected readonly notice = signal('');

  protected readonly weekday = computed(() => weekdayLabel(this.date()));
  protected readonly isToday = computed(() => this.date() >= this.today());
  protected readonly minDate = MIN_DATE;
  protected readonly isFirstDate = computed(() => this.date() <= MIN_DATE);
  protected readonly previous = computed(() => addDays(this.date(), -1));
  protected readonly next = computed(() => addDays(this.date(), 1));
  protected readonly typeById = computed(() => new Map(this.types().map((t) => [t.id, t])));
  /** 當天有排程的工作放最前面，其餘依狀態分組 */
  protected readonly groups = computed<WorkGroup[]>(() => {
    const planned: WorkSummary[] = this.day()?.plannedWorks ?? [];
    const ids = new Set(planned.map((w) => w.id));
    const others = this.works().filter((w) => !ids.has(w.id));
    return [
      { label: '這天有排的工作', works: planned },
      { label: '其他進行中的工作', works: others.filter((w) => w.status === 'IN_PROGRESS') },
      { label: '已完成的工作', works: others.filter((w) => w.status === 'COMPLETED') },
    ];
  });

  ngOnInit(): void {
    combineLatest([this.route.queryParamMap, this.reload$.pipe(startWith(undefined))])
      .pipe(
        map(([params]) => params),
        // 快速切換日期時，只採用最後一次的結果
        switchMap((params) => {
          const today = this.todayService.refresh();
          const requested = params.get('date');
          const date =
            requested && isValidDate(requested) && requested <= today ? requested : today;
          if (date !== this.date()) {
            this.day.set(null);
            this.row.set(null);
            this.draftErrors.set({});
            this.createError.set(null);
          }
          this.date.set(date);
          this.draft.update((d) => ({
            ...d,
            date,
            workId: d.workId || (params.get('work') ?? ''),
          }));
          return this.api.day(date).pipe(
            catchError((e: unknown) => {
              this.loadError.set(toApiError(e).message);
              return EMPTY;
            }),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((day) => {
        this.day.set(day);
        this.loadError.set(null);
      });
    this.loadChoices();
  }

  protected reload(): void {
    this.reload$.next();
    this.loadChoices();
  }

  protected goTo(date: string): void {
    if (!isValidDate(date) || date > this.today()) return;
    this.notice.set('');
    // 頁面從昨天開到今天時，「今天」的網址沒有變，不會觸發重新載入
    if (date === this.today() && !this.route.snapshot.queryParamMap.has('date')) {
      this.reload$.next();
      return;
    }
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { date: date === this.today() ? null : date, work: null },
      queryParamsHandling: 'merge',
    });
  }

  protected pickDate(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (isValidDate(input.value) && input.value <= this.today()) this.goTo(input.value);
    else input.value = this.date();
  }

  protected create(input: DailyRecordInput): void {
    this.createError.set(null);
    this.run(
      this.api.createRecord(input),
      () => {
        this.draft.update((d) => ({ ...d, hours: '', content: '' }));
        this.draftErrors.set({});
        this.notice.set(`已新增 ${input.durationHours} 小時。`);
        this.newForm()?.focus('hours');
      },
      (error) => {
        const errors = fieldErrors(error);
        // 新增表單沒有日期欄位，日期錯誤顯示在表單下方
        if (errors && !errors.date) this.draftErrors.set(errors);
        else this.createError.set(errors?.date ?? error.message);
      },
    );
  }

  protected title(record: RecordItem): string {
    return record.work?.title ?? '未關聯工作';
  }

  protected open(record: RecordItem, mode: RowState['mode']): void {
    this.row.set({
      record,
      mode,
      value: fromRecord(record),
      errors: {},
      message: null,
      conflict: false,
    });
    this.focus(mode === 'edit' ? `#edit-${record.id}-hours` : `#keep-${record.id}`);
  }

  protected close(id: string): void {
    this.row.set(null);
    this.focus(`#open-${id}`);
  }

  protected patchRow(change: Partial<RowState>): void {
    this.row.update((r) => r && { ...r, ...change });
  }

  protected update(row: RowState, input: DailyRecordInput): void {
    this.patchRow({ message: null, conflict: false });
    this.run(
      this.api.updateRecord(row.record.id, row.record.version, input),
      () => {
        this.notice.set(
          input.date === row.record.date ? '已儲存修改。' : `已把紀錄移到 ${input.date}。`,
        );
        this.close(row.record.id);
      },
      (error) => this.rowError(error),
    );
  }

  protected remove(row: RowState): void {
    this.run(
      this.api.deleteRecord(row.record.id, row.record.version),
      () => {
        this.row.set(null);
        this.notice.set(`已刪除 ${row.record.durationHours} 小時的紀錄。`);
        this.newForm()?.focus('workId');
      },
      (error) => this.rowError(error),
    );
  }

  protected discardAndReload(): void {
    this.row.set(null);
    this.reload();
  }

  private rowError(error: ApiError): void {
    const errors = fieldErrors(error);
    if (errors && this.row()?.mode === 'edit') {
      this.patchRow({ errors });
    } else if (error.code === 'VERSION_CONFLICT') {
      this.patchRow({
        conflict: true,
        message:
          this.row()?.mode === 'edit'
            ? '這筆紀錄剛才在別的地方被改過，所以沒有儲存。你填的內容還在畫面上。'
            : '這筆紀錄剛才在別的地方被改過，請看過最新內容再刪除。',
      });
    } else if (error.code === 'DAILY_RECORD_NOT_FOUND') {
      this.row.set(null);
      this.notice.set('這筆紀錄已經被刪除，清單已更新。');
    } else {
      this.patchRow({ message: error.message });
    }
  }

  private run<T>(
    request: Observable<T>,
    onSuccess: () => void,
    onError: (error: ApiError) => void,
  ): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.notice.set('');
    request.subscribe({
      next: () => {
        this.busy.set(false);
        onSuccess();
        this.reload$.next();
      },
      error: (e: unknown) => {
        this.busy.set(false);
        const error = toApiError(e);
        onError(error);
        // 被拒絕代表畫面上的資料已經不是最新；更新時數與選單，輸入內容不受影響
        if (
          ['DAILY_HOURS_EXCEEDED', 'DAILY_RECORD_NOT_FOUND', 'WORK_NOT_FOUND'].includes(error.code)
        ) {
          this.reload();
        }
      },
    });
  }

  private loadChoices(): void {
    this.api.allWorks().subscribe({
      next: (works) => {
        this.works.set(works);
        // 網址帶入或先前選的工作已不存在時清掉；工作是選填，不說明就會默默存成未關聯
        const { workId } = this.draft();
        if (workId && !works.some((w) => w.id === workId)) {
          this.draft.update((d) => ({ ...d, workId: '' }));
          this.draftErrors.update((e) => ({ ...e, workId: WORK_GONE }));
        }
      },
      error: (e: unknown) => this.loadError.set(toApiError(e).message),
    });
    this.api.workTypes().subscribe({
      next: (types) => this.types.set(types),
      error: (e: unknown) => this.loadError.set(toApiError(e).message),
    });
  }

  private focus(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
}
