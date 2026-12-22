import { Component, computed, effect, inject, input, model, output } from '@angular/core';
import { HolidayYears } from '../core/holiday-years';
import {
  MAX_MONTH,
  MIN_MONTH,
  addMonths,
  daysOfMonth,
  isWeekend,
  weekdayLabel,
  yearOf,
} from '../core/taiwan-date';

/** on：有效或將排入；keep：保留不動；cancel：將取消 */
export interface DateMark {
  kind: 'on' | 'keep' | 'cancel';
  label: string;
}

/** 單月月曆；官方假日由所在頁面提供的 HolidayYears 取得 */
@Component({
  selector: 'app-month-calendar',
  templateUrl: './month-calendar.html',
  styleUrl: './month-calendar.scss',
})
export class MonthCalendar {
  protected readonly holidays = inject(HolidayYears);

  /** YYYY-MM */
  readonly month = model.required<string>();
  readonly today = input.required<string>();
  readonly marks = input<ReadonlyMap<string, DateMark>>(new Map());
  /** 可以點選日期 */
  readonly selectable = input(false);
  readonly pick = output<string>();

  protected readonly weekdays = [...'一二三四五六日'];
  protected readonly year = computed(() => yearOf(this.month()));
  protected readonly title = computed(
    () => `${this.year()} 年 ${Number(this.month().slice(5))} 月`,
  );
  protected readonly atStart = computed(() => this.month() <= MIN_MONTH);
  protected readonly atEnd = computed(() => this.month() >= MAX_MONTH);
  protected readonly data = computed(() => this.holidays.get(this.year()));

  protected readonly cells = computed(() => {
    const notes = this.holidays.notes();
    return daysOfMonth(this.month()).map((date, i) => {
      const mark = this.marks().get(date);
      const weekend = isWeekend(date);
      const note = notes.get(date);
      const day = i + 1;
      return {
        date,
        day,
        mark,
        off: weekend || note !== undefined,
        today: date === this.today(),
        text: mark?.label || note || '',
        // 讀出完整日期與放假原因，不只有數字
        label: [
          `${Number(date.slice(5, 7))} 月 ${day} 日`,
          weekdayLabel(date),
          note || (note !== undefined && !weekend ? '官方假日' : ''),
        ]
          .filter(Boolean)
          .join('，'),
      };
    });
  });
  /** 第一天前面的空格數，週一為每週第一天 */
  protected readonly lead = computed(
    () => (new Date(`${this.month()}-01T00:00:00Z`).getUTCDay() + 6) % 7,
  );

  constructor() {
    effect(() => this.holidays.ensure(this.year()));
  }

  protected move(count: number): void {
    this.month.set(addMonths(this.month(), count));
  }
}
