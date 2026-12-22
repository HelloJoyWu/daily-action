import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, ParamMap, Router, RouterLink } from '@angular/router';
import {
  Observable,
  catchError,
  combineLatest,
  map,
  of,
  startWith,
  switchMap,
  Subject,
} from 'rxjs';
import { toApiError } from '../../core/api-error';
import {
  ApiService,
  OUTPUT_MODE_LABEL,
  Page,
  WORK_STATUS_LABEL,
  Work,
  WorkFilter,
  WorkStatus,
  WorkType,
} from '../../core/api.service';
import { WorksReturn } from '../../core/works-return';

const PAGE_SIZE = 20;
/** 未排程區先顯示的項數，避免把清單擠到畫面外 */
const UNSCHEDULED_PREVIEW = 6;
const UNSCHEDULED_MAX = 100;

/** 篩選條件放在網址，重新整理或返回時不會遺失；不認得的值視為沒有篩選 */
function toFilter(params: ParamMap): WorkFilter {
  const page = Number(params.get('page'));
  const status = params.get('status');
  return {
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    pageSize: PAGE_SIZE,
    status: status && status in WORK_STATUS_LABEL ? (status as WorkStatus) : undefined,
    workTypeId: params.get('type') || undefined,
  };
}

@Component({
  selector: 'app-works-page',
  imports: [RouterLink],
  templateUrl: './works-page.html',
  styleUrl: './works-page.scss',
})
export class WorksPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly reload$ = new Subject<void>();
  private readonly router = inject(Router);
  private readonly worksReturn = inject(WorksReturn);

  protected readonly filter = signal<WorkFilter>(toFilter(this.route.snapshot.queryParamMap));
  /** null 代表尚未載入完成 */
  protected readonly works = signal<Page<Work> | null>(null);
  protected readonly unscheduled = signal<Page<Work> | null>(null);
  protected readonly types = signal<WorkType[]>([]);
  protected readonly error = signal<string | null>(null);

  protected readonly typeById = computed(() => new Map(this.types().map((t) => [t.id, t])));
  protected readonly filtered = computed(
    () => !!(this.filter().status || this.filter().workTypeId),
  );
  protected readonly pageCount = computed(() =>
    Math.max(1, Math.ceil((this.works()?.total ?? 0) / PAGE_SIZE)),
  );
  protected readonly statusLabel = WORK_STATUS_LABEL;
  protected readonly statuses = Object.keys(WORK_STATUS_LABEL) as WorkStatus[];

  ngOnInit(): void {
    combineLatest([this.route.queryParamMap, this.reload$.pipe(startWith(undefined))])
      .pipe(
        map(([params]) => toFilter(params)),
        // 快速切換篩選時，只採用最後一次的結果
        switchMap((filter) => {
          this.filter.set(filter);
          this.worksReturn.url = this.router.url;
          return this.guard(this.api.works(filter));
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((page) => page && this.works.set(page));
    this.loadSides();
  }

  protected reload(): void {
    this.error.set(null);
    this.reload$.next();
    this.loadSides();
  }

  protected showAllUnscheduled(): void {
    this.guard(this.api.unscheduledWorks(UNSCHEDULED_MAX)).subscribe(
      (page) => page && this.unscheduled.set(page),
    );
  }

  protected setFilter(name: 'status' | 'type', event: Event): void {
    const value = (event.target as HTMLSelectElement).value || null;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { [name]: value, page: null },
      queryParamsHandling: 'merge',
    });
  }

  protected modes(work: Work): string {
    return work.outputModes.map((m) => OUTPUT_MODE_LABEL[m]).join('、');
  }

  private loadSides(): void {
    this.guard(this.api.workTypes()).subscribe((types) => types && this.types.set(types));
    this.guard(this.api.unscheduledWorks(UNSCHEDULED_PREVIEW)).subscribe(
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
