import { eachDate, isWeekend } from '../common/taiwan-date';

/**
 * DEC-04a 自動排程候選日規則（純函式，方便單元測試）：
 * - 週六、週日一律排除（包含政府補班週六）。
 * - 週一至週五若官方資料標示放假（國定假日、補假）則排除。
 * - 使用者對單一 Work 明確指定週末／假日屬手動例外，不在此函式處理。
 */
export function isAutoScheduleCandidate(
  date: string,
  officialIsHoliday: boolean,
): boolean {
  if (isWeekend(date)) return false;
  return !officialIsHoliday;
}

export type NonWorkdayReason = 'WEEKEND' | 'OFFICIAL_HOLIDAY';

/** 手動指定日期時，用來告訴使用者該日期為何不是預設工作日 */
export function nonWorkdayReason(
  date: string,
  officialIsHoliday: boolean | undefined,
): NonWorkdayReason | null {
  if (isWeekend(date)) return 'WEEKEND';
  if (officialIsHoliday) return 'OFFICIAL_HOLIDAY';
  return null;
}

/** 在給定區間內列出所有自動排程候選日；calendar 必須涵蓋整個區間 */
export function listAutoScheduleCandidates(
  start: string,
  end: string,
  calendar: ReadonlyMap<string, boolean>,
): string[] {
  return eachDate(start, end).filter((d) => {
    const holiday = calendar.get(d);
    if (holiday === undefined) {
      throw new Error(`Calendar does not cover ${d}`);
    }
    return isAutoScheduleCandidate(d, holiday);
  });
}
