import { isValidIsoDate } from './taiwan-date.ts';

/**
 * 解析行政院人事行政總處「中華民國政府行政機關辦公日曆表」CSV
 * （政府資料開放平臺 data.gov.tw 資料集 14718）。
 *
 * 預期欄位：西元日期、星期、是否放假、備註
 * - 西元日期：20260101、2026/1/1 或 2026-01-01
 * - 是否放假：2 = 放假、0 = 上班
 *
 * 只在自己的電腦執行，不包含在部署的程式內。規則同 backend/src/holiday/official-calendar-csv.parser.ts。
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
  constructor(message: string, line?: number) {
    super(line ? `第 ${line} 行：${message}` : message);
    this.name = 'CalendarParseError';
  }
}

const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六'];

function decodeCsv(buffer: Uint8Array): string {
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
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  const sep = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(raw);
  const [, y, m, d] = compact ?? sep ?? [];
  if (!y || !m || !d) {
    throw new CalendarParseError(`無法辨識的日期格式「${raw}」`, line);
  }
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
  input: Uint8Array | string,
): ParsedOfficialCalendar {
  const text = typeof input === 'string' ? input : decodeCsv(input);
  const lines = text.split(/\r?\n/);

  const headerIndex = lines.findIndex((l) => l.trim() !== '');
  if (headerIndex < 0) throw new CalendarParseError('檔案是空的');
  const header = splitCsvLine(lines[headerIndex]!);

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
    if (!lines[i]!.trim()) continue;
    const cells = splitCsvLine(lines[i]!);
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
  const year = Number(days[0]!.date.slice(0, 4));
  // 日期都有效、不重複、同一年，因此天數相同就是完整
  const expected =
    (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86_400_000;
  const missingDateCount = expected - days.length;

  return {
    year,
    days,
    dayCount: days.length,
    coverageStart: days[0]!.date,
    coverageEnd: days.at(-1)!.date,
    isComplete: missingDateCount === 0,
    missingDateCount,
  };
}

export const DEFAULT_SOURCE_NAME =
  '行政院人事行政總處 中華民國政府行政機關辦公日曆表（政府資料開放平臺 #14718）';

export interface CalendarFile {
  content: Uint8Array;
  fileName: string;
  sourceName?: string;
  sourceUrl?: string;
  /** 官方檔案的取得時間；未提供時以匯入時間代替 */
  fetchedAt?: Date;
}

const quote = (value: string | null) =>
  value === null ? 'NULL' : `'${value.replaceAll("'", "''")}'`;

/**
 * 產生匯入一份假日資料的 SQL，整份必須一起成功或一起退回。
 * - 同年度、內容相同的檔案重複匯入：沒有任何改變。
 * - 完整年度：啟用新版本；舊版本停用但保留，不改寫已儲存的排程。
 * - 不完整年度：保存供追查，但不啟用。
 */
export async function importSql(file: CalendarFile, now = new Date()) {
  const calendar = parseOfficialCalendarCsv(file.content);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    file.content as Uint8Array<ArrayBuffer>,
  );
  const checksum = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  const versionId = crypto.randomUUID();
  const id = quote(versionId);
  const created = `EXISTS (SELECT 1 FROM holiday_calendar_version WHERE id = ${id})`;
  const days = calendar.days.map((d) => [d.date, Number(d.isHoliday), d.note]);
  const sql = [
    `INSERT OR IGNORE INTO holiday_calendar_version
       (id, year, source_name, source_url, source_file_name, fetched_at, checksum_sha256,
        day_count, coverage_start, coverage_end, is_complete, is_active, imported_at)
     VALUES (${[
       id,
       calendar.year,
       quote(file.sourceName ?? DEFAULT_SOURCE_NAME),
       quote(file.sourceUrl ?? null),
       quote(file.fileName),
       quote((file.fetchedAt ?? now).toISOString()),
       quote(checksum),
       calendar.dayCount,
       quote(calendar.coverageStart),
       quote(calendar.coverageEnd),
       Number(calendar.isComplete),
       0,
       quote(now.toISOString()),
     ].join(', ')});`,
    `INSERT INTO holiday_calendar_day (version_id, date, is_holiday, note)
     SELECT ${id}, value ->> 0, value ->> 1, value ->> 2
     FROM json_each(${quote(JSON.stringify(days))}) WHERE ${created};`,
    ...(calendar.isComplete
      ? [
          `UPDATE holiday_calendar_version SET is_active = 0
           WHERE year = ${calendar.year} AND is_active = 1 AND ${created};`,
          `UPDATE holiday_calendar_version SET is_active = 1 WHERE id = ${id};`,
        ]
      : []),
  ];
  return { versionId, calendar, checksum, sql };
}
