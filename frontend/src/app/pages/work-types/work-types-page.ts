import {
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  inject,
  signal,
} from '@angular/core';
import { Observable } from 'rxjs';
import { ApiError, toApiError } from '../../core/api-error';
import { ApiService, WorkType } from '../../core/api.service';

const MAX_NAME_LENGTH = 50;
const DEFAULT_COLOR = '#12604a';

interface Draft {
  name: string;
  color: string;
}

/** 目前展開的列：修改中、確認刪除中，或只是顯示錯誤 */
interface RowState {
  id: string;
  mode: 'edit' | 'delete' | 'message';
  draft: Draft;
  error: string | null;
}

function validateName(name: string): string | null {
  const length = [...name.trim()].length;
  if (!length) return '請輸入名稱。';
  if (length > MAX_NAME_LENGTH) return `名稱最多 ${MAX_NAME_LENGTH} 個字，目前 ${length} 個字。`;
  return null;
}

function saveErrorText(error: ApiError, name: string): string {
  return error.code === 'WORK_TYPE_NAME_CONFLICT'
    ? `已經有「${name.trim()}」了，大小寫不同也算同名。`
    : error.message;
}

@Component({
  selector: 'app-work-types-page',
  templateUrl: './work-types-page.html',
  styleUrl: './work-types-page.scss',
})
export class WorkTypesPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** null 代表尚未載入完成 */
  protected readonly types = signal<WorkType[] | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly draft = signal<Draft>({ name: '', color: DEFAULT_COLOR });
  protected readonly createError = signal<string | null>(null);
  protected readonly row = signal<RowState | null>(null);
  protected readonly busy = signal(false);
  /** 給螢幕報讀器的操作結果 */
  protected readonly notice = signal('');

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.api.workTypes().subscribe({
      next: (types) => {
        this.types.set(types);
        this.loadError.set(null);
      },
      error: (e: unknown) => this.loadError.set(toApiError(e).message),
    });
  }

  protected valueOf(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected patchDraft(change: Partial<Draft>): void {
    this.draft.update((d) => ({ ...d, ...change }));
    this.createError.set(null);
  }

  protected create(event: Event): void {
    event.preventDefault();
    const draft = this.draft();
    const invalid = validateName(draft.name);
    if (invalid) {
      this.createError.set(invalid);
      this.focus('#new-name');
      return;
    }
    this.run(
      this.api.createWorkType(draft),
      (created) => {
        this.draft.set({ name: '', color: draft.color });
        this.createError.set(null);
        this.notice.set(`已新增「${created.name}」。`);
        this.focus('#new-name');
      },
      (error) => {
        this.createError.set(saveErrorText(error, draft.name));
        this.focus('#new-name');
      },
    );
  }

  protected startEdit(t: WorkType): void {
    this.row.set({
      id: t.id,
      mode: 'edit',
      // 瀏覽器的顏色欄位只接受小寫
      draft: { name: t.name, color: t.color.toLowerCase() },
      error: null,
    });
    this.focus(`#name-${t.id}`);
  }

  protected askDelete(t: WorkType): void {
    this.row.set({
      id: t.id,
      mode: 'delete',
      draft: { name: t.name, color: t.color },
      error: null,
    });
    this.focus(`#keep-${t.id}`);
  }

  protected closeRow(id: string): void {
    this.row.set(null);
    this.focus(`#edit-${id}`);
  }

  protected patchRow(change: Partial<Draft>): void {
    this.row.update((r) => r && { ...r, draft: { ...r.draft, ...change }, error: null });
  }

  protected saveRow(event: Event, id: string): void {
    event.preventDefault();
    const row = this.row();
    if (!row) return;
    const invalid = validateName(row.draft.name);
    if (invalid) {
      this.row.set({ ...row, error: invalid });
      this.focus(`#name-${id}`);
      return;
    }
    this.run(
      this.api.updateWorkType(id, row.draft),
      (updated) => {
        this.notice.set(`已儲存「${updated.name}」。`);
        this.closeRow(id);
      },
      (error) => {
        this.row.set({ ...row, error: saveErrorText(error, row.draft.name) });
        this.focus(`#name-${id}`);
      },
    );
  }

  protected remove(t: WorkType): void {
    this.run(
      this.api.deleteWorkType(t.id),
      () => {
        this.notice.set(`已刪除「${t.name}」。`);
        this.row.set(null);
        this.focus('#new-name');
      },
      (error) => {
        const text =
          error.code === 'WORK_TYPE_IN_USE' ? '已有工作使用這個類型，無法刪除。' : error.message;
        this.row.set({
          id: t.id,
          mode: 'message',
          draft: { name: t.name, color: t.color },
          error: text,
        });
        this.focus(`#edit-${t.id}`);
      },
    );
  }

  /** 送出變更；成功後重新載入清單，資料已被別處刪除時也重新載入 */
  private run<T>(
    request: Observable<T>,
    onSuccess: (value: T) => void,
    onError: (error: ApiError) => void,
  ): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.notice.set('');
    request.subscribe({
      next: (value) => {
        this.busy.set(false);
        onSuccess(value);
        this.load();
      },
      error: (e: unknown) => {
        this.busy.set(false);
        const error = toApiError(e);
        if (error.code === 'WORK_TYPE_NOT_FOUND') {
          this.row.set(null);
          this.loadError.set('這個工作類型已經被刪除，清單已更新。');
          this.api.workTypes().subscribe({
            next: (types) => this.types.set(types),
            error: (err: unknown) => this.loadError.set(toApiError(err).message),
          });
          return;
        }
        onError(error);
      },
    });
  }

  private focus(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
}
