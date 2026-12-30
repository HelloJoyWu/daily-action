import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  TemplateRef,
  computed,
  effect,
  inject,
  input,
  model,
  output,
} from '@angular/core';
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
import { WeekStart } from '../core/week-start';

/** on：有效或將排入；keep：保留不動；cancel：將取消 */
export interface DateMark {
  kind: 'on' | 'keep' | 'cancel';
  label: string;
}

/** 提供給自訂日期格的資料 */
export interface CalendarCell {
  date: string;
  day: number;
  /** 週末或官方假日 */
  off: boolean;
  today: boolean;
  text: string;
  label: string;
}

/** 單月月曆；官方假日由所在頁面提供的 HolidayYears 取得 */
@Component({
  selector: 'app-month-calendar',
  imports: [NgTemplateOutlet],
  templateUrl: './month-calendar.html',
  styleUrl: './month-calendar.scss',
})
export class MonthCalendar {
  protected readonly holidays = inject(HolidayYears);
  private readonly weekStart = inject(WeekStart).day;

  /** YYYY-MM */
  readonly month = model.required<string>();
  readonly today = input.required<string>();
  readonly marks = input<ReadonlyMap<string, DateMark>>(new Map());
  /** 可以點選日期 */
  readonly selectable = input(false);
  readonly pick = output<string>();
  /** 自訂日期格內容；提供時不使用 marks 與 selectable */
  readonly cell = input<TemplateRef<{ $implicit: CalendarCell }>>();

  protected readonly weekdays = computed(() =>
    Array.from({ length: 7 }, (_, i) => {
      const day = (this.weekStart() + i) % 7;
      return { label: '日一二三四五六'[day], off: day === 0 || day === 6 };
    }),
  );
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
  /** 第一天前面的空格數 */
  protected readonly lead = computed(
    () => (new Date(`${this.month()}-01T00:00:00Z`).getUTCDay() + 7 - this.weekStart()) % 7,
  );

  constructor() {
    effect(() => this.holidays.ensure(this.year()));
  }

  protected move(count: number): void {
    this.month.set(addMonths(this.month(), count));
  }
}
