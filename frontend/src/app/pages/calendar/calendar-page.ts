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
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  Observable,
  Subject,
  catchError,
  combineLatest,
  distinctUntilChanged,
  map,
  of,
  startWith,
  switchMap,
} from 'rxjs';
import { Account } from '../../core/account';
import { toApiError } from '../../core/api-error';
import {
  ApiService,
  CalendarDay,
  CalendarMonth,
  DayView,
  Page,
  Work,
  WorkSummary,
  WorkType,
} from '../../core/api.service';
import { HolidayYears } from '../../core/holiday-years';
import { isValidDate, weekdayLabel } from '../../core/taiwan-date';
import { Today } from '../../core/today';
import { CalendarCell, MonthCalendar } from '../../shared/month-calendar';
import { Move, MoveDialog, MoveResult } from './move-dialog';

/** 一格最多顯示幾項工作，其餘以「還有 N 項」表示 */
const MAX_CHIPS = 3;
const UNSCHEDULED_PREVIEW = 6;
const UNSCHEDULED_MAX = 100;

type PlannedWork = CalendarMonth['works'][number];

@Component({
  selector: 'app-calendar-page',
  imports: [RouterLink, MonthCalendar, MoveDialog],
  providers: [HolidayYears],
  templateUrl: './calendar-page.html',
  styleUrl: './calendar-page.scss',
})
export class CalendarPage implements OnInit {
  private readonly api = inject(ApiService);
  protected readonly account = inject(Account);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly reload$ = new Subject<void>();
  private readonly toToday$ = new Subject<void>();
  protected readonly holidays = inject(HolidayYears);

  protected readonly today = inject(Today).date;
  /** 選取的日期；月份由它決定，網址只需要記一個值 */
  protected readonly date = signal(this.today());
  protected readonly month = computed(() => this.date().slice(0, 7));
  private readonly loadedMonth = signal<CalendarMonth | null>(null);
  private readonly loadedDay = signal<DayView | null>(null);
  /** 切換後、新資料到達前為 null，不顯示別的月份或日期的內容 */
  protected readonly data = computed(() => {
    const data = this.loadedMonth();
    return data?.month === this.month() ? data : null;
  });
  protected readonly day = computed(() => {
    const day = this.loadedDay();
    return day?.date === this.date() ? day : null;
  });
  protected readonly unscheduled = signal<Page<Work> | null>(null);
  protected readonly types = signal<WorkType[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal('');
  /** 拖曳中的工作 */
  protected readonly dragging = signal<Move | null>(null);
  protected readonly over = signal<string | null>(null);
  /** 確認視窗中的改期 */
  protected readonly moving = signal<Move | null>(null);

  protected readonly weekday = computed(() => weekdayLabel(this.date()));
  protected readonly isFuture = computed(() => this.date() > this.today());
  protected readonly holidayNote = computed(() => this.holidays.notes().get(this.date()));
  protected readonly typeById = computed(() => new Map(this.types().map((t) => [t.id, t])));
  protected readonly exportUrl = computed(() =>
    this.api.calendarExportUrl(this.month(), this.account.code),
  );
  private readonly workById = computed(
    () => new Map((this.data()?.works ?? []).map((w) => [w.id, w])),
  );
  private readonly dayByDate = computed(
    () => new Map((this.data()?.days ?? []).map((d) => [d.date, d])),
  );
  protected readonly planned = computed(() => this.worksOn(this.date()));

  ngOnInit(): void {
    const reload$ = this.reload$.pipe(startWith(undefined));
    const date$ = combineLatest([
      this.route.queryParamMap,
      this.toToday$.pipe(startWith(undefined)),
    ]).pipe(
      map(([params]) => {
        const date = params.get('date');
        return date && isValidDate(date) ? date : this.today();
      }),
    );
    date$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((date) => this.date.set(date));
    // 快速切換時只採用最後一次的結果
    combineLatest([
      date$.pipe(
        map((d) => d.slice(0, 7)),
        distinctUntilChanged(),
      ),
      reload$,
    ])
      .pipe(
        switchMap(([month]) => this.guard(this.api.calendar(month))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((data) => data && this.loadedMonth.set(data));
    combineLatest([date$.pipe(distinctUntilChanged()), reload$])
      .pipe(
        switchMap(([date]) => this.guard(this.api.day(date))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((day) => day && this.loadedDay.set(day));
    this.loadSides();
  }

  protected reload(): void {
    this.error.set(null);
    this.reload$.next();
    this.loadSides();
  }

  protected select(date: string): void {
    this.notice.set('');
    void this.goTo(date);
  }

  protected changeMonth(month: string): void {
    this.select(this.today().startsWith(month) ? this.today() : `${month}-01`);
  }

  protected showAllUnscheduled(): void {
    this.guard(this.api.unscheduledWorks(UNSCHEDULED_MAX)).subscribe(
      (page) => page && this.unscheduled.set(page),
    );
  }

  protected cellOf(date: string): { day?: CalendarDay; shown: PlannedWork[]; count: number } {
    const works = this.worksOn(date);
    return {
      day: this.dayByDate().get(date),
      shown: works.slice(0, MAX_CHIPS),
      count: works.length,
    };
  }

  protected cellLabel(cell: CalendarCell, count: number, day?: CalendarDay): string {
    return [
      cell.label,
      cell.today && '今天',
      count && `排 ${count} 項`,
      day?.recordCount && `已記錄 ${day.totalHours} 小時，${day.recordCount} 筆`,
    ]
      .filter(Boolean)
      .join('，');
  }

  protected color(work: WorkSummary): string | undefined {
    return this.typeById().get(work.workTypeId)?.color;
  }

  protected startDrag(event: DragEvent, work: PlannedWork | Work, from: string | null): void {
    if (work.status === 'COMPLETED') return;
    event.dataTransfer?.setData('text/plain', work.title);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    this.dragging.set({ work, from, to: null });
  }

  protected dragOver(event: DragEvent, date: string): void {
    if (!this.canDrop(date)) return;
    event.preventDefault();
    this.over.set(date);
  }

  protected dragLeave(event: DragEvent, date: string): void {
    // 移到格子裡的子元素上也會觸發，不算離開
    const inside = (event.currentTarget as Node).contains(event.relatedTarget as Node | null);
    if (!inside && this.over() === date) this.over.set(null);
  }

  protected drop(event: DragEvent, date: string): void {
    if (!this.canDrop(date)) return;
    event.preventDefault();
    this.openMove({ ...this.dragging()!, to: date });
    this.endDrag();
  }

  protected endDrag(): void {
    this.dragging.set(null);
    this.over.set(null);
  }

  protected openMove(move: Move): void {
    this.notice.set('');
    this.moving.set(move);
  }

  protected finishMove(move: Move, result: MoveResult): void {
    this.moving.set(null);
    this.reload();
    if (result.conflict) {
      this.notice.set('這項工作剛才在別的地方被改過，所以沒有儲存。月曆已更新，請再試一次。');
      return;
    }
    this.notice.set(
      move.from
        ? `已把「${move.work.title}」從 ${move.from} 改到 ${result.to}。`
        : `已把「${move.work.title}」排到 ${result.to}。`,
    );
    void this.goTo(result.to).then(() =>
      afterNextRender(
        () =>
          this.host.nativeElement
            .querySelector<HTMLElement>(`[data-date="${result.to}"] button`)
            ?.focus(),
        { injector: this.injector },
      ),
    );
  }

  private canDrop(date: string): boolean {
    const id = this.dragging()?.work.id;
    return !!id && !!this.data() && !this.dayByDate().get(date)?.plannedWorkIds.includes(id);
  }

  private worksOn(date: string): PlannedWork[] {
    const ids = this.dayByDate().get(date)?.plannedWorkIds ?? [];
    return ids.map((id) => this.workById().get(id)!);
  }

  private goTo(date: string): Promise<boolean> {
    // 頁面從昨天開到今天時，「今天」的網址沒有變，不會觸發重新載入
    if (date === this.today() && !this.route.snapshot.queryParamMap.has('date')) {
      this.toToday$.next();
      return Promise.resolve(true);
    }
    return this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { date: date === this.today() ? null : date },
    });
  }

  private loadSides(): void {
    this.guard(this.api.workTypes()).subscribe((types) => types && this.types.set(types));
    const size = this.unscheduled()?.pageSize ?? UNSCHEDULED_PREVIEW;
    this.guard(this.api.unscheduledWorks(size)).subscribe(
      (page) => page && this.unscheduled.set(page),
    );
  }

  /** 失敗時顯示錯誤並回傳 null，已載入的內容保留在畫面上 */
  private guard<T>(request: Observable<T>): Observable<T | null> {
    return request.pipe(
      catchError((e: unknown) => {
        this.error.set(toApiError(e).message);
        return of(null);
      }),
    );
  }
}
