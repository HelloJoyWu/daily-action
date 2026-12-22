import { Injectable, computed, inject, signal } from '@angular/core';
import { ApiService, YearHolidays } from './api.service';
import { toApiError } from './api-error';

/**
 * 月曆用的官方假日，按年度載入一次。
 * 由各頁面自行提供（providers），離開頁面就丟棄，不會一直用到舊版本。
 */
@Injectable()
export class HolidayYears {
  private readonly api = inject(ApiService);
  private readonly loaded = signal<ReadonlyMap<number, YearHolidays>>(new Map());
  private readonly pending = new Set<number>();

  readonly error = signal<string | null>(null);
  /** date -> 官方備註（可能是空字串） */
  readonly notes = computed(
    () =>
      new Map(
        [...this.loaded().values()].flatMap((y) =>
          y.holidays.map((h) => [h.date, h.note] as const),
        ),
      ),
  );

  /** undefined 代表還沒載入 */
  get(year: number): YearHolidays | undefined {
    return this.loaded().get(year);
  }

  ensure(year: number): void {
    if (this.get(year) || this.pending.has(year)) return;
    this.pending.add(year);
    this.api.holidays(year).subscribe({
      next: (data) => {
        this.pending.delete(year);
        this.error.set(null);
        this.loaded.update((m) => new Map(m).set(year, data));
      },
      error: (e: unknown) => {
        this.pending.delete(year);
        this.error.set(toApiError(e).message);
      },
    });
  }

  /** 官方資料已更新：丟掉並重新載入 */
  refresh(): void {
    const years = [...this.loaded().keys()];
    this.loaded.set(new Map());
    years.forEach((y) => this.ensure(y));
  }
}
