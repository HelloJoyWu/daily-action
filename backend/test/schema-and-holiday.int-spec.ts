/**
 * 整合測試：在真實 MariaDB 的測試資料庫上執行 migration，驗證資料庫約束與假日資料匯入。
 *
 * ⚠️ 會清空 DB_TEST_NAME（預設 worklog_test）資料庫，請勿指向正式資料庫。
 */
import 'reflect-metadata';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { HolidayDataIncompleteError } from '../src/common/app-error';
import { buildDataSourceOptions } from '../src/config/database.config';
import { HolidayCalendarService } from '../src/holiday/holiday-calendar.service';
import { buildSyntheticCalendarCsv } from '../src/holiday/testing/synthetic-calendar';

config({ quiet: true });

const testDbName = process.env.DB_TEST_NAME ?? 'worklog_test';
if (!/test/i.test(testDbName)) {
  throw new Error(`拒絕在名稱不含 test 的資料庫執行：${testDbName}`);
}

let ds: DataSource;

type Row = Record<string, unknown>;
const q = (sql: string, params: unknown[] = []): Promise<Row[]> =>
  ds.query(sql, params);

async function insertWorkType(name = `type-${randomUUID().slice(0, 8)}`) {
  const id = randomUUID();
  await q('INSERT INTO work_type (id, name, color) VALUES (?, ?, ?)', [
    id,
    name,
    '#1E88E5',
  ]);
  return id;
}

async function insertWork(
  opts: { startDate?: string | null; days?: number } = {},
) {
  const typeId = await insertWorkType();
  const id = randomUUID();
  await q(
    `INSERT INTO work (id, work_type_id, title, start_date, estimated_duration_days, version)
     VALUES (?, ?, ?, ?, ?, 1)`,
    [id, typeId, '修改 BOM', opts.startDate ?? null, opts.days ?? 5],
  );
  return id;
}

async function insertPlanned(
  workId: string,
  date: string,
  extra: Partial<{
    state: string;
    source: string;
    cancelReason: string | null;
    cancelledAt: string | null;
    calendarVersionId: string | null;
  }> = {},
) {
  await q(
    `INSERT INTO planned_date (id, work_id, date, state, source, calendar_version_id, cancel_reason, cancelled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      randomUUID(),
      workId,
      date,
      extra.state ?? 'ACTIVE',
      extra.source ?? 'MANUAL',
      extra.calendarVersionId ?? null,
      extra.cancelReason ?? null,
      extra.cancelledAt ?? null,
    ],
  );
}

beforeAll(async () => {
  ds = new DataSource({
    ...buildDataSourceOptions({ ...process.env, DB_NAME: testDbName }),
    logging: false,
  });
  await ds.initialize();
  await ds.dropDatabase();
  await ds.runMigrations();
});

afterAll(async () => {
  await ds?.destroy();
});

describe('Migration', () => {
  it('建立所有資料表', async () => {
    const rows = await q(
      `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? ORDER BY 1`,
      [testDbName],
    );
    expect(rows.map((r) => r.t)).toEqual([
      'daily_record',
      'holiday_calendar_day',
      'holiday_calendar_version',
      'migrations',
      'planned_date',
      'work',
      'work_day',
      'work_output_mode',
      'work_type',
    ]);
  });
});

it('每條連線都使用 UTC，與資料庫主機的時區無關', async () => {
  const rows = await Promise.all(
    [1, 2, 3].map(() =>
      q('SELECT @@session.time_zone AS tz, CONNECTION_ID() AS id, SLEEP(0.1)'),
    ),
  );
  expect(rows.map(([r]) => r.tz)).toEqual(['+00:00', '+00:00', '+00:00']);
  expect(new Set(rows.map(([r]) => r.id)).size).toBe(3);
});

describe('WorkType 約束', () => {
  it('名稱不分大小寫唯一（ECN / ecn）', async () => {
    await insertWorkType('ECN');
    await expect(insertWorkType('ecn')).rejects.toThrow(/Duplicate entry/);
  });

  it('顏色必須是 #RRGGBB', async () => {
    await expect(
      q('INSERT INTO work_type (id, name, color) VALUES (?, ?, ?)', [
        randomUUID(),
        'RFQ',
        'red',
      ]),
    ).rejects.toThrow(/ck_work_type_color/);
  });

  it('已有 Work 引用時無法刪除 WorkType', async () => {
    const workId = await insertWork();
    const [{ typeId }] = await q(
      'SELECT work_type_id AS typeId FROM work WHERE id = ?',
      [workId],
    );
    await expect(
      q('DELETE FROM work_type WHERE id = ?', [typeId]),
    ).rejects.toThrow(/foreign key constraint fails/);
  });
});

describe('Work 約束', () => {
  it('PO-01 資料層：只填預估天數、開始日為 null 可以儲存，且沒有任何 PlannedDate', async () => {
    const id = await insertWork({ startDate: null, days: 5 });
    const [w] = await q(
      'SELECT start_date, estimated_duration_days, status FROM work WHERE id = ?',
      [id],
    );
    expect(w).toEqual({
      start_date: null,
      estimated_duration_days: 5,
      status: 'IN_PROGRESS',
    });
    const [{ n }] = await q(
      'SELECT COUNT(*) AS n FROM planned_date WHERE work_id = ?',
      [id],
    );
    expect(Number(n)).toBe(0);
  });

  it('預估天數必須 ≥ 1', async () => {
    await expect(insertWork({ days: 0 })).rejects.toThrow(
      /ck_work_estimated_days/,
    );
  });

  it('輸出性質可多選，同一選項不可重複', async () => {
    const id = await insertWork();
    await q(
      `INSERT INTO work_output_mode (work_id, mode) VALUES (?, 'ADD'), (?, 'UPDATE')`,
      [id, id],
    );
    await expect(
      q(`INSERT INTO work_output_mode (work_id, mode) VALUES (?, 'ADD')`, [id]),
    ).rejects.toThrow(/Duplicate entry/);
  });
});

describe('PlannedDate 約束', () => {
  it('同一 Work 同一天只能有一筆 ACTIVE', async () => {
    const id = await insertWork();
    await insertPlanned(id, '2026-10-26');
    await expect(insertPlanned(id, '2026-10-26')).rejects.toThrow(
      /uq_planned_date_work_active_date/,
    );
  });

  it('同一天可保留多筆 CANCELLED 歷史，並可再新增一筆 ACTIVE', async () => {
    const id = await insertWork();
    const cancelled = {
      state: 'CANCELLED',
      cancelReason: 'WORK_COMPLETED',
      cancelledAt: '2026-10-23 10:00:00',
    };
    await insertPlanned(id, '2026-10-27', cancelled);
    await insertPlanned(id, '2026-10-27', cancelled);
    await insertPlanned(id, '2026-10-27');
    const [{ n }] = await q(
      `SELECT COUNT(*) AS n FROM planned_date WHERE work_id = ? AND state = 'ACTIVE'`,
      [id],
    );
    expect(Number(n)).toBe(1);
  });

  it('不同 Work 可排在同一天', async () => {
    const a = await insertWork();
    const b = await insertWork();
    await insertPlanned(a, '2026-10-28');
    await expect(insertPlanned(b, '2026-10-28')).resolves.not.toThrow();
  });

  it('CANCELLED 必須有取消原因與時間；ACTIVE 不可有', async () => {
    const id = await insertWork();
    await expect(
      insertPlanned(id, '2026-10-29', { state: 'CANCELLED' }),
    ).rejects.toThrow(/ck_planned_date_cancel_consistency/);
    await expect(
      insertPlanned(id, '2026-10-29', { cancelReason: 'USER_REMOVED' }),
    ).rejects.toThrow(/ck_planned_date_cancel_consistency/);
  });

  it('AUTO 日期必須記錄驗證用的假日資料版本', async () => {
    const id = await insertWork();
    await expect(
      insertPlanned(id, '2026-10-30', { source: 'AUTO' }),
    ).rejects.toThrow(/ck_planned_date_auto_verified/);
  });
});

describe('DailyRecord 約束', () => {
  it('同一 Work 同一天允許多筆', async () => {
    const id = await insertWork();
    for (const h of [1.5, 2]) {
      await q(
        `INSERT INTO daily_record (id, work_id, date, duration_hour, content) VALUES (?, ?, '2026-10-23', ?, '內容')`,
        [randomUUID(), id, h],
      );
    }
    const rows = await q(
      `SELECT duration_hour FROM daily_record WHERE work_id = ? ORDER BY duration_hour`,
      [id],
    );
    expect(rows.map((r) => r.duration_hour)).toEqual(['1.5', '2.0']);
  });

  it.each([
    [0, false],
    [-1, false],
    [0.1, true],
    [24, true],
    [24.1, false],
  ])('單筆時數 %s → 允許 = %s', async (hour, ok) => {
    const id = await insertWork();
    const p = q(
      `INSERT INTO daily_record (id, work_id, date, duration_hour, content) VALUES (?, ?, '2026-10-23', ?, 'x')`,
      [randomUUID(), id, hour],
    );
    if (ok) await expect(p).resolves.toBeDefined();
    else await expect(p).rejects.toThrow(/ck_daily_record_hour/);
  });
});

describe('官方假日資料匯入（以自製樣本測試，非官方資料）', () => {
  let service: HolidayCalendarService;
  const csv2026 = Buffer.from(
    buildSyntheticCalendarCsv(2026, {
      holidays: { '2026-10-26': '假設的平日假日' },
    }),
  );

  beforeAll(() => {
    service = new HolidayCalendarService(ds);
  });

  it('匯入完整年度後啟用，並記錄來源與 checksum', async () => {
    const r = await service.importCsv({
      content: csv2026,
      fileName: '2026.csv',
      sourceUrl: 'https://data.gov.tw/dataset/14718',
      fetchedAt: new Date('2026-10-23T02:00:00Z'),
    });
    expect(r).toMatchObject({
      year: 2026,
      created: true,
      isComplete: true,
      isActive: true,
      dayCount: 365,
    });
    expect(r.checksumSha256).toMatch(/^[0-9a-f]{64}$/);
    const [cov] = await service.getCoverage([2026]);
    expect(cov).toMatchObject({ year: 2026, available: true });
  });

  it('重複匯入同一份檔案不建立新版本', async () => {
    const r = await service.importCsv({
      content: csv2026,
      fileName: 'again.csv',
    });
    expect(r.created).toBe(false);
    const versions = await service.listVersions();
    expect(versions.filter((v) => v.year === 2026)).toHaveLength(1);
  });

  it('新版本取代舊版本，但已存排程仍指向原版本（不悄悄改寫）', async () => {
    const [oldCov] = await service.getCoverage([2026]);
    const workId = await insertWork();
    await insertPlanned(workId, '2026-10-27', {
      source: 'AUTO',
      calendarVersionId: oldCov.versionId,
    });

    const r = await service.importCsv({
      content: Buffer.from(
        buildSyntheticCalendarCsv(2026, {
          holidays: { '2026-10-27': '假設：新版本新增的假日' },
        }),
      ),
      fileName: '2026-v2.csv',
    });
    expect(r).toMatchObject({ created: true, isActive: true });
    expect(r.supersededVersionId).toBe(oldCov.versionId);

    const [pd] = await q(
      `SELECT calendar_version_id AS v, state FROM planned_date WHERE work_id = ?`,
      [workId],
    );
    expect(pd).toEqual({ v: oldCov.versionId, state: 'ACTIVE' });
  });

  it('同一年度不能同時有兩個啟用版本（資料庫層保護）', async () => {
    await expect(
      q(`UPDATE holiday_calendar_version SET is_active = 1 WHERE year = 2026`),
    ).rejects.toThrow(/uq_holiday_version_active_year/);
  });

  it('不完整年度保存但不啟用', async () => {
    const r = await service.importCsv({
      content: Buffer.from(
        buildSyntheticCalendarCsv(2027, { omit: ['2027-12-31'] }),
      ),
      fileName: '2027-partial.csv',
    });
    expect(r).toMatchObject({
      year: 2027,
      created: true,
      isComplete: false,
      isActive: false,
      missingDateCount: 1,
    });
  });

  it('PO-12 跨年其中一年缺資料：整體拒絕並回傳缺少年份', async () => {
    expect(await service.findMissingYears('2026-12-28', '2027-01-08')).toEqual([
      2027,
    ]);
    const err = await service
      .loadCalendarOrThrow('2026-12-28', '2027-01-08')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HolidayDataIncompleteError);
    expect((err as HolidayDataIncompleteError).getResponse()).toMatchObject({
      code: 'HOLIDAY_DATA_INCOMPLETE',
      details: { missingYears: [2027] },
    });
  });

  it('資料完整時載入區間日曆（使用啟用中的新版本）', async () => {
    const cal = await service.loadCalendarOrThrow('2026-10-23', '2026-10-27');
    expect([...cal.days.entries()]).toEqual([
      ['2026-10-23', false],
      ['2026-10-24', true],
      ['2026-10-25', true],
      ['2026-10-26', false],
      ['2026-10-27', true],
    ]);
  });
});

describe('Migration down', () => {
  it('可完整回復（revert）', async () => {
    for (let i = 0; i < ds.migrations.length; i++) {
      await ds.undoLastMigration();
    }
    const rows = await q(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = ? AND table_name <> 'migrations'`,
      [testDbName],
    );
    expect(rows).toHaveLength(0);
    await ds.runMigrations();
  });
});
