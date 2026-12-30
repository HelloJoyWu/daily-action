import { Hono } from 'hono/quick';
import type { YearCalendar } from './auto-schedule.ts';
import type { Env } from './env.ts';
import { AppError } from './errors.ts';
import type { SessionDb } from './session-db.ts';
import { taiwanToday } from './taiwan-date.ts';
import { queryInt, queryOf } from './validation.ts';

interface CalendarRow {
  year: number;
  versionId: string;
  /** 日期的 JSON 清單 */
  holidays: string;
}

/** 各年度啟用中的版本與平日假日。週末不論官方標示都不是工作日，因此不讀取 */
export const selectCalendars = (db: SessionDb, fromYear: number) =>
  db
    .prepare(
      `SELECT v.year, v.id AS versionId, (
         SELECT json_group_array(d.date) FROM holiday_calendar_day d
         WHERE d.version_id = v.id AND d.is_holiday = 1
           AND strftime('%w', d.date) NOT IN ('0', '6')) AS holidays
       FROM holiday_calendar_version v WHERE v.is_active = 1 AND v.year >= ?`,
    )
    .bind(fromYear);

export const toCalendars = (rows: unknown[]): Map<number, YearCalendar> =>
  new Map(
    (rows as CalendarRow[]).map((r) => [
      r.year,
      {
        versionId: r.versionId,
        holidays: new Set(JSON.parse(r.holidays) as string[]),
      },
    ]),
  );

export const holidayCalendar = new Hono<Env>()
  /** ?years=2026,2027；未提供時為今年 */
  .get('/coverage', async (c) => {
    const text = c.req.query('years') ?? taiwanToday(c.get('now')).slice(0, 4);
    const years = text.split(',').map((y) => Number(y.trim()));
    if (years.some((y) => !Number.isInteger(y) || y < 1900 || y > 2999)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'years 必須是以逗號分隔的西元年',
      );
    }
    const db = c.get('db');
    const [rows] = await db.read([
      db
        .prepare(
          `SELECT y.value AS year, v.id IS NOT NULL AS available, v.id AS versionId,
             v.source_name AS sourceName, v.fetched_at AS fetchedAt, v.checksum_sha256 AS checksumSha256
           FROM (SELECT DISTINCT value FROM json_each(?)) y
           LEFT JOIN holiday_calendar_version v ON v.year = y.value AND v.is_active = 1
           ORDER BY y.value`,
        )
        .bind(JSON.stringify(years)),
    ]);
    return c.json(rows!.map((r) => ({ ...r, available: !!r.available })));
  })
  /** ?year=2026：供月曆標示放假日。含週末；note 為官方備註，例如國定假日名稱 */
  .get('/holidays', async (c) => {
    const { year } = queryOf(c, { year: queryInt(1000, 9999) });
    const db = c.get('db');
    const [version, holidays] = await db.read([
      db
        .prepare(
          'SELECT id FROM holiday_calendar_version WHERE year = ? AND is_active = 1',
        )
        .bind(year),
      db
        .prepare(
          `SELECT d.date, d.note FROM holiday_calendar_version v
           JOIN holiday_calendar_day d ON d.version_id = v.id
           WHERE v.year = ? AND v.is_active = 1 AND d.is_holiday = 1 ORDER BY d.date`,
        )
        .bind(year),
    ]);
    return c.json({ year, versionId: version![0]?.id ?? null, holidays });
  })
  /** 所有匯入紀錄，含來源、檢查碼、是否啟用 */
  .get('/versions', async (c) => {
    const db = c.get('db');
    const [rows] = await db.read([
      db.prepare(
        `SELECT id, year, source_name AS sourceName, source_url AS sourceUrl,
           source_file_name AS sourceFileName, fetched_at AS fetchedAt,
           checksum_sha256 AS checksumSha256, day_count AS dayCount,
           coverage_start AS coverageStart, coverage_end AS coverageEnd,
           is_complete AS isComplete, is_active AS isActive, imported_at AS importedAt
         FROM holiday_calendar_version ORDER BY year, imported_at DESC, id`,
      ),
    ]);
    return c.json(
      rows!.map((r) => ({
        ...r,
        isComplete: !!r.isComplete,
        isActive: !!r.isActive,
      })),
    );
  });
