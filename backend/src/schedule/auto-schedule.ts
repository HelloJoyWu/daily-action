import { HttpStatus } from '@nestjs/common';
import { AppError, HolidayDataIncompleteError } from '../common/app-error';
import { eachDate, MAX_DATE, yearOf } from '../common/taiwan-date';
import { isAutoScheduleCandidate } from '../holiday/workday-rules';

export interface YearCalendar {
  versionId: string;
  holidays: ReadonlySet<string>;
}

export interface CalendarVersionRef {
  year: number;
  versionId: string;
}

export interface AutoSchedule {
  dates: string[];
  /** 計算時走訪過的每個年度，依年度遞增 */
  calendarVersions: CalendarVersionRef[];
}

/**
 * 從 startDate（含當日）往後收集 count 個候選工作日（DEC-04a）。
 * 走訪到缺資料的年度就整體拒絕，不回傳部分結果（DEC-04b）。
 */
export async function computeAutoSchedule(
  startDate: string,
  count: number,
  getYear: (year: number) => Promise<YearCalendar | null> | YearCalendar | null,
): Promise<AutoSchedule> {
  const dates: string[] = [];
  const calendarVersions: CalendarVersionRef[] = [];
  const firstYear = yearOf(startDate);
  for (let year = firstYear; year <= yearOf(MAX_DATE); year++) {
    const calendar = await getYear(year);
    if (!calendar) throw new HolidayDataIncompleteError([year]);
    calendarVersions.push({ year, versionId: calendar.versionId });
    const from = year === firstYear ? startDate : `${year}-01-01`;
    for (const date of eachDate(from, `${year}-12-31`)) {
      if (isAutoScheduleCandidate(date, calendar.holidays.has(date))) {
        dates.push(date);
        if (dates.length === count) return { dates, calendarVersions };
      }
    }
  }
  throw new AppError(
    'SCHEDULE_RANGE_EXCEEDED',
    `從 ${startDate} 起到 ${MAX_DATE} 為止，排不滿 ${count} 個工作日`,
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
