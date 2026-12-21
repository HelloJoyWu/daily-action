import { eachDate, isWeekend } from '../../common/taiwan-date';

/**
 * 產生「自製測試用」辦公日曆 CSV，格式模仿官方資料。
 * ⚠️ 不是官方資料，日期只為測試規則而設計，不可匯入正式資料庫。
 */
export function buildSyntheticCalendarCsv(
  year: number,
  options: {
    /** 平日放假（國定假日／補假） */
    holidays?: Record<string, string>;
    /** 補班週六（官方上班） */
    makeupWorkdays?: Record<string, string>;
    /** 刻意省略的日期（模擬不完整資料） */
    omit?: string[];
    bom?: boolean;
  } = {},
): string {
  const weekday = ['日', '一', '二', '三', '四', '五', '六'];
  const omit = new Set(options.omit ?? []);
  const rows = ['西元日期,星期,是否放假,備註'];
  for (const d of eachDate(`${year}-01-01`, `${year}-12-31`)) {
    if (omit.has(d)) continue;
    const holidayNote = options.holidays?.[d];
    const makeupNote = options.makeupWorkdays?.[d];
    const isHoliday = makeupNote ? false : !!holidayNote || isWeekend(d);
    const w = weekday[new Date(`${d}T00:00:00Z`).getUTCDay()];
    rows.push(
      `${d.replace(/-/g, '')},${w},${isHoliday ? 2 : 0},${holidayNote ?? makeupNote ?? ''}`,
    );
  }
  return (options.bom ? '\uFEFF' : '') + rows.join('\r\n') + '\r\n';
}
