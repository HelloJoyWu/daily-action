import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  model,
  output,
} from '@angular/core';
import type { WorkSummary } from '../../core/api.service';
import { DailyRecordInput } from '../../core/api.service';
import { RecordErrors, RecordValue, toRecordInput, validateRecord } from './record-value';

export interface WorkGroup {
  label: string;
  works: WorkSummary[];
}

const FIELDS: (keyof RecordValue)[] = ['workId', 'date', 'hours', 'content'];

/** 新增與修改共用的紀錄表單；輸入內容由父元件保管，送出失敗時不會遺失 */
@Component({
  selector: 'app-record-form',
  templateUrl: './record-form.html',
  styleUrl: './record-form.scss',
})
export class RecordForm {
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** 同一頁有多個表單時，讓欄位 id 不重複 */
  readonly prefix = input.required<string>();
  readonly groups = input.required<WorkGroup[]>();
  readonly today = input.required<string>();
  readonly showDate = input(false);
  readonly submitLabel = input.required<string>();
  readonly busy = input(false);
  readonly value = model.required<RecordValue>();
  readonly errors = model.required<RecordErrors>();
  readonly save = output<DailyRecordInput>();

  /** 已選的工作不在選單裡 */
  protected readonly unlisted = computed(() => {
    const id = this.value().workId;
    return !!id && !this.groups().some((g) => g.works.some((w) => w.id === id));
  });

  protected set(field: keyof RecordValue, event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)
      .value;
    this.value.update((v) => ({ ...v, [field]: value }));
    this.errors.update((e) => ({ ...e, [field]: undefined }));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (this.busy()) return;
    const errors = validateRecord(this.value(), this.today());
    this.errors.set(errors);
    const first = FIELDS.find((f) => errors[f]);
    if (first) this.focus(first);
    else this.save.emit(toRecordInput(this.value()));
  }

  focus(field: keyof RecordValue): void {
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>(`#${CSS.escape(`${this.prefix()}-${field}`)}`)
          ?.focus(),
      { injector: this.injector },
    );
  }
}
