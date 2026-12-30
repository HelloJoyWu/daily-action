import { AppError } from './errors.ts';
import { MAX_DATE } from './taiwan-date.ts';

/** M4-D2：一項工作最多 366 天有效排程 */
export const MAX_SCHEDULE_DATES = 366;

export const scheduleTooLong = () =>
  new AppError(
    422,
    'SCHEDULE_TOO_LONG',
    `一項工作最多只能排 ${MAX_SCHEDULE_DATES} 天，請減少天數或拆成多項工作`,
    { max: MAX_SCHEDULE_DATES },
  );

export interface YearCalendar {
  versionId: string;
  /** 週一至週五之中，官方標示放假的日期 */
  holidays: ReadonlySet<string>;
}

const DAY = 86_400_000;
const LAST = Date.parse(MAX_DATE);

export function isWeekend(value: string): boolean {
  const day = new Date(value).getUTCDay();
  return day === 0 || day === 6;
}

/**
 * 從 startDate（含當日）往後收集 count 個工作日（DEC-04a）：
 * 週末一律排除（包含補班週六），平日排除官方標示放假的日期。
 * 走訪到缺資料的年度就整體拒絕，不回傳部分結果（DEC-04b）。
 */
export function computeAutoSchedule(
  startDate: string,
  count: number,
  getYear: (year: number) => YearCalendar | null,
): {
  dates: string[];
  /** 走訪過的每個年度，依年度遞增 */
  calendarVersions: { year: number; versionId: string }[];
} {
  if (count > MAX_SCHEDULE_DATES) throw scheduleTooLong();
  const dates: string[] = [];
  const calendarVersions: { year: number; versionId: string }[] = [];
  let calendar: YearCalendar | null = null;
  let year = 0;
  for (let t = Date.parse(startDate); t <= LAST; t += DAY) {
    const at = new Date(t);
    if (at.getUTCFullYear() !== year) {
      year = at.getUTCFullYear();
      calendar = getYear(year);
      if (!calendar) {
        throw new AppError(
          422,
          'HOLIDAY_DATA_INCOMPLETE',
          `缺少 ${year} 年完整官方假日資料，無法自動排程。可改為手動指定日期（需確認未經官方假日資料驗證）。`,
          { missingYears: [year] },
        );
      }
      calendarVersions.push({ year, versionId: calendar.versionId });
    }
    const weekday = at.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const date = at.toISOString().slice(0, 10);
    if (calendar!.holidays.has(date)) continue;
    dates.push(date);
    if (dates.length === count) return { dates, calendarVersions };
  }
  throw new AppError(
    422,
    'SCHEDULE_RANGE_EXCEEDED',
    `從 ${startDate} 起到 ${MAX_DATE} 為止，排不滿 ${count} 個工作日`,
  );
}
