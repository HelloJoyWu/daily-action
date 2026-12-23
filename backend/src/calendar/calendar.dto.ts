import { ValidateBy } from 'class-validator';
import { isValidIsoDate } from '../common/taiwan-date';
import type { WorkSummary } from '../daily-record/daily-record.dto';

export class MonthQueryDto {
  @ValidateBy({
    name: 'isMonth',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' && isValidIsoDate(`${value}-01`),
      defaultMessage: () => 'month 必須是有效的 YYYY-MM 月份',
    },
  })
  month!: string;
}

export interface CalendarDay {
  date: string;
  /** 當天有有效排程的工作；與 recordedWorks 互不推算 */
  plannedWorkIds: string[];
  totalHours: number;
  /** 可見紀錄的筆數，不是工作數 */
  recordCount: number;
  /** 未關聯工作的時數，已包含在 totalHours */
  unlinkedHours: number;
  /** 不含未關聯的紀錄；同工作同日的多筆紀錄合併計算 */
  recordedWorks: { workId: string; hours: number }[];
}

export interface CalendarResponse {
  month: string;
  totalHours: number;
  unlinkedHours: number;
  /** version 供畫面調整排程時使用 */
  works: (WorkSummary & { version: number })[];
  /** 只列有排程或有紀錄的日期 */
  days: CalendarDay[];
  typeHours: { workTypeId: string; hours: number }[];
}
