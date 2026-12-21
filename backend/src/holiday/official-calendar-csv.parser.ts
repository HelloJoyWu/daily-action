import { daysInYear, eachDate, isValidIsoDate } from '../common/taiwan-date';

/**
 * 解析行政院人事行政總處「中華民國政府行政機關辦公日曆表」CSV
 * （政府資料開放平臺 data.gov.tw 資料集 14718）。
 *
 * 預期欄位：西元日期、星期、是否放假、備註
 * - 西元日期：20260101、2026/1/1 或 2026-01-01
 * - 是否放假：2 = 放假、0 = 上班
 *
 * 注意：此解析器依已知格式撰寫，尚未以實際下載的官方檔案驗證（M0 測試使用自製樣本）。
 * 若官方欄位名稱或代碼不同，解析會明確失敗，不會默默匯入錯誤資料。
 */

export interface OfficialCalendarDay {
  date: string;
  isHoliday: boolean;
  note: string;
}

export interface ParsedOfficialCalendar {
  year: number;
  days: OfficialCalendarDay[];
  dayCount: number;
  coverageStart: string;
  coverageEnd: string;
  /** 涵蓋該年度每一天才算完整 */
  isComplete: boolean;
  missingDateCount: number;
}

export class CalendarParseError extends Error {
  constructor(
    message: string,
    public readonly line?: number,
  ) {
    super(line ? `第 ${line} 行：${message}` : message);
    this.name = 'CalendarParseError';
  }
}

const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六'];

export function decodeCsv(buffer: Buffer): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    // 部分政府開放資料仍以 Big5 編碼提供
    text = new TextDecoder('big5').decode(buffer);
  }
  return text.replace(/^\uFEFF/, '');
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells.map((c) => c.trim());
}

function normalizeDate(raw: string, line: number): string {
  let y: string, m: string, d: string;
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  const sep = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(raw);
  if (compact) [, y, m, d] = compact;
  else if (sep) [, y, m, d] = sep;
  else throw new CalendarParseError(`無法辨識的日期格式「${raw}」`, line);
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  if (!isValidIsoDate(iso)) {
    throw new CalendarParseError(`不存在的日期「${raw}」`, line);
  }
  return iso;
}

function findColumn(header: string[], names: string[]): number {
  return header.findIndex((h) =>
    names.some((n) => h.replace(/\s/g, '').toLowerCase() === n.toLowerCase()),
  );
}

export function parseOfficialCalendarCsv(
  input: Buffer | string,
): ParsedOfficialCalendar {
  const text = typeof input === 'string' ? input : decodeCsv(input);
  const lines = text.split(/\r?\n/);

  const headerIndex = lines.findIndex((l) => l.trim() !== '');
  if (headerIndex < 0) throw new CalendarParseError('檔案是空的');
  const header = splitCsvLine(lines[headerIndex]);

  const dateCol = findColumn(header, ['西元日期', 'date']);
  const holidayCol = findColumn(header, ['是否放假', 'isholiday']);
  const weekdayCol = findColumn(header, ['星期', 'week']);
  const noteCol = findColumn(header, ['備註', 'description', 'note']);
  if (dateCol < 0 || holidayCol < 0) {
    throw new CalendarParseError(
      `找不到必要欄位「西元日期」「是否放假」，實際表頭：${header.join(', ')}`,
      headerIndex + 1,
    );
  }

  const byDate = new Map<string, OfficialCalendarDay>();
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const lineNo = i + 1;
    if (lines[i].trim() === '') continue;
    const cells = splitCsvLine(lines[i]);
    const date = normalizeDate(cells[dateCol] ?? '', lineNo);

    const flag = cells[holidayCol] ?? '';
    let isHoliday: boolean;
    if (flag === '2') isHoliday = true;
    else if (flag === '0') isHoliday = false;
    else {
      throw new CalendarParseError(
        `「是否放假」只接受 0（上班）或 2（放假），實際為「${flag}」`,
        lineNo,
      );
    }

    if (weekdayCol >= 0 && cells[weekdayCol]) {
      const expected = WEEKDAY_ZH[new Date(`${date}T00:00:00Z`).getUTCDay()];
      if (cells[weekdayCol] !== expected) {
        throw new CalendarParseError(
          `${date} 應為星期${expected}，檔案寫星期${cells[weekdayCol]}`,
          lineNo,
        );
      }
    }

    if (byDate.has(date)) {
      throw new CalendarParseError(`日期 ${date} 重複`, lineNo);
    }
    byDate.set(date, {
      date,
      isHoliday,
      note: (noteCol >= 0 ? (cells[noteCol] ?? '') : '').slice(0, 100),
    });
  }

  if (byDate.size === 0) throw new CalendarParseError('沒有任何日期資料');

  const days = [...byDate.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  const years = new Set(days.map((d) => d.date.slice(0, 4)));
  if (years.size !== 1) {
    throw new CalendarParseError(
      `一個檔案只能包含單一年度，實際包含：${[...years].join(', ')}`,
    );
  }
  const year = Number(days[0].date.slice(0, 4));
  const expectedDays = eachDate(`${year}-01-01`, `${year}-12-31`);
  const missingDateCount = expectedDays.filter((d) => !byDate.has(d)).length;

  return {
    year,
    days,
    dayCount: days.length,
    coverageStart: days[0].date,
    coverageEnd: days[days.length - 1].date,
    isComplete: missingDateCount === 0 && days.length === daysInYear(year),
    missingDateCount,
  };
}
