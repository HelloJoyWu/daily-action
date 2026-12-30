import { Hono } from 'hono/quick';
import {
  computeAutoSchedule,
  isWeekend,
  MAX_SCHEDULE_DATES,
  scheduleTooLong,
  type YearCalendar,
} from './auto-schedule.ts';
import type { Env } from './env.ts';
import { AppError, validationError, workNotFound } from './errors.ts';
import { selectCalendars, toCalendars } from './holidays.ts';
import type { SessionDb } from './session-db.ts';
import { yearOf } from './taiwan-date.ts';
import {
  bodyOf,
  date,
  flag,
  idOf,
  int,
  listOf,
  nullable,
  offsetOf,
  oneOf,
  optional,
  pageRules,
  queryOf,
  uuid,
  version,
  withDefault,
} from './validation.ts';
import {
  assertVersion,
  clearGuard,
  estimatedDays,
  isGuardFailure,
  retryRequired,
  selectWork,
  toWorkResponse,
  type WorkRow,
} from './works.ts';

interface PlannedRow {
  id: string;
  date: string;
  state: string;
  source: 'AUTO' | 'MANUAL';
  holidayOverride: number;
  unverifiedConfirmed: number;
  calendarVersionId: string | null;
  cancelReason: string | null;
  cancelledAt: string | null;
}
/** 準備新增的日期 */
type NewDate = Pick<PlannedRow, 'date' | 'source' | 'calendarVersionId'> & {
  holidayOverride: boolean;
  unverifiedConfirmed: boolean;
};

const COLUMNS = `id, date, state, source, holiday_override AS holidayOverride,
  unverified_confirmed AS unverifiedConfirmed, calendar_version_id AS calendarVersionId,
  cancel_reason AS cancelReason, cancelled_at AS cancelledAt`;

const toResponse = (p: PlannedRow) => ({
  ...p,
  holidayOverride: !!p.holidayOverride,
  unverifiedConfirmed: !!p.unverifiedConfirmed,
});

const selectActive = (db: SessionDb, workId: string) =>
  db
    .prepare(
      `SELECT ${COLUMNS} FROM planned_date WHERE work_id = ? AND state = 'ACTIVE' ORDER BY date`,
    )
    .bind(workId);

/** 計算排程需要的全部資料，同一個時間點 */
async function load(
  db: SessionDb,
  id: string,
  expected: number,
  fromYear: number,
) {
  const [work, active, calendars] = await db.read<unknown>([
    selectWork(db, id),
    selectActive(db, id),
    selectCalendars(db, fromYear),
  ]);
  const current = assertVersion(work![0] as WorkRow | undefined, expected);
  // 已完成的工作必須先重新開啟（DEC-03d）
  if (current.status === 'COMPLETED') {
    throw new AppError(
      409,
      'WORK_COMPLETED',
      '工作已完成，請先重新開啟再調整排程',
    );
  }
  return {
    work: current,
    active: active as PlannedRow[],
    calendars: toCalendars(calendars!),
  };
}

const saveRules = {
  version,
  mode: oneOf('AUTO', 'MANUAL'),
  dates: listOf(
    {
      date,
      /** 使用者已確認：非工作日仍要排 */
      holidayOverride: withDefault(flag, false),
      /** 使用者已確認：該年度沒有官方假日資料可驗證 */
      unverifiedConfirmed: withDefault(flag, false),
    },
    'date',
    MAX_SCHEDULE_DATES,
    scheduleTooLong,
  ),
  /** 畫面顯示時各年度的假日資料版本；null 代表當時沒有完整資料 */
  calendarVersions: listOf(
    { year: int(1000, 9999), versionId: nullable(uuid) },
    'year',
    MAX_SCHEDULE_DATES,
  ),
  /** 僅 AUTO：與預覽相同的起始日、天數 */
  startDate: optional(date),
  estimatedDurationDays: optional(estimatedDays),
};
type SaveDto = Awaited<ReturnType<typeof bodyOf<typeof saveRules>>>;

/** 檢查 mode 與欄位的搭配；AUTO 回傳計算參數，MANUAL 回傳 null */
function parseMode(dto: SaveDto): { startDate: string; days: number } | null {
  const { startDate, estimatedDurationDays: days } = dto;
  const fields: Record<string, string[]> = {};
  if (dto.mode === 'MANUAL') {
    if (startDate !== undefined) fields.startDate = ['MANUAL 不可提供'];
    if (days !== undefined) fields.estimatedDurationDays = ['MANUAL 不可提供'];
    if (Object.keys(fields).length) throw validationError(fields);
    return null;
  }
  if (dto.dates.some((d) => d.holidayOverride || d.unverifiedConfirmed)) {
    fields.dates = ['AUTO 不可帶有確認旗標'];
  }
  if (startDate === undefined) fields.startDate = ['AUTO 必須提供'];
  if (days === undefined) fields.estimatedDurationDays = ['AUTO 必須提供'];
  if (
    startDate === undefined ||
    days === undefined ||
    Object.keys(fields).length
  ) {
    throw validationError(fields);
  }
  return { startDate, days };
}

/** 該年度目前的假日資料；缺資料為 null。畫面看到的版本不同時拋出 409 */
function calendarLookup(dto: SaveDto, calendars: Map<number, YearCalendar>) {
  const shown = new Map(dto.calendarVersions.map((v) => [v.year, v.versionId]));
  /** 實際用到的年度與版本，寫入時要再確認一次 */
  const used = new Map<number, string | null>();
  const get = (year: number): YearCalendar | null => {
    const calendar = calendars.get(year) ?? null;
    if (used.has(year)) return calendar;
    if (!shown.has(year)) {
      throw validationError({
        calendarVersions: [`缺少 ${year} 年的假日資料版本`],
      });
    }
    const actual = calendar?.versionId ?? null;
    if (actual !== shown.get(year)) {
      throw new AppError(
        409,
        'CALENDAR_CHANGED',
        `${year} 年的官方假日資料已更新，請重新確認排程`,
        { years: [year] },
      );
    }
    used.set(year, actual);
    return calendar;
  };
  return { get, used };
}

/** 重新計算並要求結果與使用者確認的日期完全相同 */
function verifyAuto(
  dto: SaveDto,
  { startDate, days }: { startDate: string; days: number },
  calendarOf: (year: number) => YearCalendar | null,
): string[] {
  const { dates } = computeAutoSchedule(startDate, days, calendarOf);
  const submitted = new Set(dto.dates.map((d) => d.date));
  if (
    submitted.size !== dates.length ||
    !dates.every((d) => submitted.has(d))
  ) {
    throw new AppError(
      422,
      'SCHEDULE_PREVIEW_MISMATCH',
      '日期與自動排程結果不符，請重新預覽',
    );
  }
  return dates;
}

/** 檢查手動新增的日期是否都有必要、且沒有多餘的使用者確認 */
function verifyManual(
  dates: SaveDto['dates'],
  calendarOf: (year: number) => YearCalendar | null,
): NewDate[] {
  const superfluous: string[] = [];
  const unverified: string[] = [];
  const nonWorkday: string[] = [];
  const added = dates
    .toSorted((a, b) => (a.date < b.date ? -1 : 1))
    .map(({ date, holidayOverride, unverifiedConfirmed }): NewDate => {
      const calendar = calendarOf(yearOf(date));
      // 缺資料時只能判斷週末
      const needsOverride =
        isWeekend(date) || (calendar?.holidays.has(date) ?? false);
      if (
        (holidayOverride && !needsOverride) ||
        (unverifiedConfirmed && calendar)
      ) {
        superfluous.push(date);
      }
      if (!calendar && !unverifiedConfirmed) unverified.push(date);
      if (needsOverride && !holidayOverride) nonWorkday.push(date);
      return {
        date,
        source: 'MANUAL',
        holidayOverride,
        unverifiedConfirmed,
        calendarVersionId: calendar?.versionId ?? null,
      };
    });
  if (superfluous.length) {
    throw validationError({
      dates: [`確認旗標與實際狀況不符：${superfluous.join('、')}`],
    });
  }
  if (unverified.length) {
    throw new AppError(
      422,
      'UNVERIFIED_CONFIRMATION_REQUIRED',
      '部分日期沒有官方假日資料可驗證，請確認後再儲存',
      { dates: unverified },
    );
  }
  if (nonWorkday.length) {
    throw new AppError(
      422,
      'HOLIDAY_OVERRIDE_REQUIRED',
      '部分日期是週末或官方假日，請確認後再儲存',
      { dates: nonWorkday },
    );
  }
  return added;
}

/** 計算要取消與新增哪些日期；不寫入 */
function plan(
  dto: SaveDto,
  auto: ReturnType<typeof parseMode>,
  active: PlannedRow[],
  calendarOf: (year: number) => YearCalendar | null,
): { removed: string[]; added: NewDate[] } {
  const existing = new Set(active.map((p) => p.date));
  let target: Set<string>;
  let added: NewDate[];
  if (auto) {
    const dates = verifyAuto(dto, auto, calendarOf);
    // 起始日之前的排程保留（M1-D3）
    const retained = active
      .map((p) => p.date)
      .filter((d) => d < auto.startDate);
    target = new Set([...retained, ...dates]);
    added = dates
      .filter((d) => !existing.has(d))
      .map((date) => ({
        date,
        source: 'AUTO',
        holidayOverride: false,
        unverifiedConfirmed: false,
        calendarVersionId: calendarOf(yearOf(date))!.versionId,
      }));
  } else {
    target = new Set(dto.dates.map((d) => d.date));
    // 已存在的日期保留原列與當初的確認證據，請求中的旗標不採用
    added = verifyManual(
      dto.dates.filter((d) => !existing.has(d.date)),
      calendarOf,
    );
  }
  if (target.size > MAX_SCHEDULE_DATES) throw scheduleTooLong();
  return {
    removed: active.filter((p) => !target.has(p.date)).map((p) => p.id),
    added,
  };
}

/** 整批寫入。第一步確認讀取之後工作與用到的假日資料都沒有變，不符就全部退回 */
const saveStatements = (
  db: SessionDb,
  id: string,
  expected: number,
  used: Map<number, string | null>,
  { removed, added }: ReturnType<typeof plan>,
  now: string,
) => [
  db
    .prepare(
      `INSERT INTO batch_guard SELECT EXISTS (
         SELECT 1 FROM work WHERE id = ?1 AND version = ?2 AND deleted_at IS NULL AND status = 'IN_PROGRESS'
       ) AND NOT EXISTS (
         SELECT 1 FROM json_each(?3) u
         LEFT JOIN holiday_calendar_version v ON v.year = u.value ->> 0 AND v.is_active = 1
         WHERE v.id IS NOT u.value ->> 1)`,
    )
    .bind(id, expected, JSON.stringify([...used])),
  db
    .prepare(
      `UPDATE planned_date SET state = 'CANCELLED', cancel_reason = 'USER_REMOVED',
         cancelled_at = ?2, updated_at = ?2
       WHERE id IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify(removed), now),
  // 用一個 JSON 參數傳入，不受每個查詢 100 個參數的限制
  db
    .prepare(
      `INSERT INTO planned_date (id, work_id, date, source, holiday_override,
         unverified_confirmed, calendar_version_id, created_at, updated_at)
       SELECT value ->> 0, ?1, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, ?3, ?3
       FROM json_each(?2)`,
    )
    .bind(
      id,
      JSON.stringify(
        added.map((d) => [
          crypto.randomUUID(),
          d.date,
          d.source,
          Number(d.holidayOverride),
          Number(d.unverifiedConfirmed),
          d.calendarVersionId,
        ]),
      ),
      now,
    ),
  // 排程不在 work 表內，仍須更新 Work 讓 version 剛好加 1
  db
    .prepare(
      'UPDATE work SET version = version + 1, updated_at = ? WHERE id = ?',
    )
    .bind(now, id),
  clearGuard(db),
  selectWork(db, id),
  selectActive(db, id),
];

/** 掛在 /works/:id/schedule */
export const schedule = new Hono<Env>()
  .get('/', async (c) => {
    const id = idOf(c);
    const { state, ...query } = queryOf(c, {
      ...pageRules,
      state: withDefault(oneOf('ACTIVE', 'CANCELLED', 'ALL'), 'ACTIVE'),
    });
    const db = c.get('db');
    const where = "work_id = ?1 AND (?2 = 'ALL' OR state = ?2)";
    const [work, items, count] = await db.read<unknown>([
      db
        .prepare('SELECT id FROM work WHERE id = ? AND deleted_at IS NULL')
        .bind(id),
      db
        .prepare(
          `SELECT ${COLUMNS} FROM planned_date WHERE ${where} ORDER BY date, id LIMIT ?3 OFFSET ?4`,
        )
        .bind(id, state, query.pageSize, offsetOf(query)),
      db
        .prepare(`SELECT COUNT(*) AS n FROM planned_date WHERE ${where}`)
        .bind(id, state),
    ]);
    if (!work!.length) throw workNotFound();
    return c.json({
      items: (items as PlannedRow[]).map(toResponse),
      ...query,
      total: (count![0] as { n: number }).n,
    });
  })
  /** 只計算，不寫入任何資料 */
  .post('/preview', async (c) => {
    const id = idOf(c);
    const dto = await bodyOf(c, {
      version,
      startDate: date,
      estimatedDurationDays: estimatedDays,
    });
    const { startDate } = dto;
    const { active, calendars } = await load(
      c.get('db'),
      id,
      dto.version,
      yearOf(startDate),
    );
    const { dates, calendarVersions } = computeAutoSchedule(
      startDate,
      dto.estimatedDurationDays,
      (year) => calendars.get(year) ?? null,
    );
    const next = new Set(dates);
    const retainedDates = active
      .filter((p) => p.date < startDate)
      .map((p) => p.date);
    if (retainedDates.length + dates.length > MAX_SCHEDULE_DATES) {
      throw scheduleTooLong();
    }
    return c.json({
      workId: id,
      ...dto,
      dates,
      /** 早於起始日而保留的日期（M1-D3） */
      retainedDates,
      /** 儲存後會被取消的日期；source 讓畫面標示手動加入的日期 */
      cancelDates: active
        .filter((p) => p.date >= startDate && !next.has(p.date))
        .map(({ date, source }) => ({ date, source })),
      calendarVersions,
    });
  })
  .put('/', async (c) => {
    const id = idOf(c);
    const dto = await bodyOf(c, saveRules);
    const auto = parseMode(dto);
    const db = c.get('db');
    const years = [
      ...dto.dates.map((d) => yearOf(d.date)),
      ...(auto ? [yearOf(auto.startDate)] : []),
    ];
    // 寫入被退回時重新讀取一次，由同樣的檢查說明原因
    for (let attempt = 0; attempt < 2; attempt++) {
      const { work, active, calendars } = await load(
        db,
        id,
        dto.version,
        years.length ? Math.min(...years) : 9999,
      );
      const calendar = calendarLookup(dto, calendars);
      const changes = plan(dto, auto, active, calendar.get);
      if (!changes.removed.length && !changes.added.length) {
        return c.json({
          work: toWorkResponse(work),
          activePlannedDates: active.map(toResponse),
        });
      }
      try {
        const results = await db.write<unknown>(
          saveStatements(
            db,
            id,
            dto.version,
            calendar.used,
            changes,
            c.get('now').toISOString(),
          ),
        );
        return c.json({
          work: toWorkResponse(results.at(-2)![0] as WorkRow),
          activePlannedDates: (results.at(-1) as PlannedRow[]).map(toResponse),
        });
      } catch (e) {
        if (!isGuardFailure(e)) throw e;
      }
    }
    throw retryRequired();
  });
