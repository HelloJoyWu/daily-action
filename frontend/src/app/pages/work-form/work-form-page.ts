import {
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { forkJoin, of } from 'rxjs';
import { toApiError } from '../../core/api-error';
import { ApiService, OUTPUT_MODE_LABEL, OutputMode, Work, WorkType } from '../../core/api.service';
import { WorksReturn } from '../../core/works-return';
import {
  EMPTY_FORM,
  WorkFormErrors,
  WorkFormValue,
  fromWork,
  toWorkInput,
  validateWorkForm,
} from './work-form';

const FIELD_ORDER: [keyof WorkFormValue, string][] = [
  ['title', '#title'],
  ['workTypeId', '#type'],
  ['outputModes', '#mode-ADD'],
  ['days', '#days'],
  ['startDate', '#start'],
];

/** 新增（/works/new）與修改（/works/:id/edit）共用 */
@Component({
  selector: 'app-work-form-page',
  imports: [RouterLink],
  templateUrl: './work-form-page.html',
  styleUrl: './work-form-page.scss',
})
export class WorkFormPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  private readonly listUrl = inject(WorksReturn).url;
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** 路由參數；新增時沒有 */
  readonly id = input<string>();

  /** null 代表尚未載入完成 */
  protected readonly types = signal<WorkType[] | null>(null);
  /** 修改時載入的原始內容，version 用來偵測別處的修改 */
  protected readonly work = signal<Work | null>(null);
  protected readonly value = signal<WorkFormValue>(EMPTY_FORM);
  protected readonly errors = signal<WorkFormErrors>({});
  protected readonly loadError = signal<string | null>(null);
  protected readonly saveError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly busy = signal(false);

  protected readonly heading = computed(() => (this.id() ? '修改工作' : '新增工作'));
  protected readonly modes = Object.entries(OUTPUT_MODE_LABEL) as [OutputMode, string][];
  /** 修改時回到工作內容；新增時回到清單，保留原本的篩選與頁數 */
  protected readonly backUrl = computed(() => {
    const id = this.id();
    return id ? this.router.createUrlTree(['/works', id]) : this.router.parseUrl(this.listUrl);
  });

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    const id = this.id();
    this.loadError.set(null);
    forkJoin({ types: this.api.workTypes(), work: id ? this.api.work(id) : of(null) }).subscribe({
      next: ({ types, work }) => {
        this.types.set(types);
        this.work.set(work);
        this.value.set(work ? fromWork(work) : EMPTY_FORM);
        this.errors.set({});
        this.saveError.set(null);
        this.conflict.set(false);
        this.focus('#title');
      },
      error: (e: unknown) => this.loadError.set(toApiError(e).message),
    });
  }

  protected set(field: 'title' | 'workTypeId' | 'days' | 'startDate', event: Event): void {
    this.patch({ [field]: (event.target as HTMLInputElement | HTMLSelectElement).value });
  }

  protected toggleMode(mode: OutputMode, event: Event): void {
    const others = this.value().outputModes.filter((m) => m !== mode);
    const checked = (event.target as HTMLInputElement).checked;
    this.patch({ outputModes: checked ? [...others, mode] : others });
  }

  /** thenSchedule：新增後直接前往自動排程 */
  protected save(event: Event, thenSchedule: boolean): void {
    event.preventDefault();
    if (this.busy()) return;
    const errors = validateWorkForm(this.value());
    // 日期只填一半時，瀏覽器回報的值是空字串；不可當成「沒填」存掉
    const start = this.host.nativeElement.querySelector<HTMLInputElement>('#start');
    if (start?.validity.badInput) errors.startDate = '日期沒有填完整。';
    this.errors.set(errors);
    this.saveError.set(null);
    this.conflict.set(false);
    if (this.focusFirst(errors)) return;

    this.busy.set(true);
    const input = toWorkInput(this.value());
    const work = this.work();
    const request = work
      ? this.api.updateWork(work.id, work.version, input)
      : this.api.createWork(input);
    request.subscribe({
      next: (saved) => {
        if (work) void this.router.navigateByUrl(this.backUrl());
        else if (thenSchedule) void this.router.navigate(['/works', saved.id, 'auto']);
        // 新增的工作排在清單最前面，回到沒有篩選的第一頁才看得到
        else void this.router.navigateByUrl('/works');
      },
      error: (e: unknown) => {
        this.busy.set(false);
        this.handleSaveError(toApiError(e).code, toApiError(e).message);
      },
    });
  }

  private handleSaveError(code: string, message: string): void {
    if (code === 'WORK_TYPE_NOT_FOUND') {
      this.patch({ workTypeId: '' });
      this.errors.set({ workTypeId: '這個類型已經被刪除，請重新選擇。' });
      this.focus('#type');
      this.api.workTypes().subscribe({
        next: (types) => this.types.set(types),
        error: (e: unknown) => this.saveError.set(toApiError(e).message),
      });
      return;
    }
    this.conflict.set(code === 'VERSION_CONFLICT');
    this.saveError.set(
      code === 'VERSION_CONFLICT'
        ? '這項工作剛才在別的地方被改過，所以沒有儲存。你填的內容還在畫面上。'
        : message,
    );
  }

  private patch(change: Partial<WorkFormValue>): void {
    this.value.update((v) => ({ ...v, ...change }));
    this.errors.update((e) => {
      const next = { ...e };
      for (const key of Object.keys(change) as (keyof WorkFormValue)[]) delete next[key];
      return next;
    });
  }

  private focusFirst(errors: WorkFormErrors): boolean {
    const first = FIELD_ORDER.find(([field]) => errors[field]);
    if (first) this.focus(first[1]);
    return !!first;
  }

  private focus(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
}
