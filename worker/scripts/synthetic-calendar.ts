export interface CalendarOptions {
  /** 平日放假（國定假日／補假） */
  holidays?: Record<string, string>;
  /** 補班週六（官方上班） */
  makeupWorkdays?: Record<string, string>;
  /** 刻意省略的日期（模擬不完整資料） */
  omit?: string[];
  bom?: boolean;
}

/**
 * 產生「自製測試用」辦公日曆 CSV，格式模仿官方資料。
 * ⚠️ 不是官方資料，日期只為測試規則而設計，不可匯入正式資料庫。
 */
export function buildSyntheticCalendarCsv(
  year: number,
  options: CalendarOptions = {},
): string {
  const weekday = ['日', '一', '二', '三', '四', '五', '六'];
  const omit = new Set(options.omit ?? []);
  const rows = ['西元日期,星期,是否放假,備註'];
  const end = Date.UTC(year, 11, 31);
  for (let t = Date.UTC(year, 0, 1); t <= end; t += 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    const day = new Date(t).getUTCDay();
    if (omit.has(d)) continue;
    const holidayNote = options.holidays?.[d];
    const makeupNote = options.makeupWorkdays?.[d];
    const isHoliday = makeupNote
      ? false
      : !!holidayNote || day === 0 || day === 6;
    rows.push(
      `${d.replace(/-/g, '')},${weekday[day]},${isHoliday ? 2 : 0},${holidayNote ?? makeupNote ?? ''}`,
    );
  }
  return (options.bom ? '\uFEFF' : '') + rows.join('\r\n') + '\r\n';
}
