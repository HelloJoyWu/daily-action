/**
 * 假日查詢 API 整合測試。假日資料為自製測試資料，不是官方日曆。
 *
 * ⚠️ 會清空 DB_TEST_NAME（預設 worklog_test）資料庫。
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { API_PREFIX } from '../src/app-setup';
import type { YearHolidays } from '../src/holiday/holiday-calendar.dto';
import { HolidayCalendarService } from '../src/holiday/holiday-calendar.service';
import { buildSyntheticCalendarCsv } from '../src/holiday/testing/synthetic-calendar';
import { createTestApp } from './support/test-app';

let app: NestExpressApplication;
let service: HolidayCalendarService;
const get = (qs: string) =>
  request(app.getHttpServer()).get(
    `/${API_PREFIX}/holiday-calendar/holidays${qs}`,
  );
const importCsv = (
  year: number,
  options: Parameters<typeof buildSyntheticCalendarCsv>[1],
) =>
  service.importCsv({
    content: Buffer.from(buildSyntheticCalendarCsv(year, options)),
    fileName: `${year}.csv`,
  });

beforeAll(async () => {
  ({ app } = await createTestApp());
  service = app.get(HolidayCalendarService);
});

afterAll(async () => {
  await app?.close();
});

describe('GET /holiday-calendar/holidays', () => {
  it('缺資料或不完整的年度回 versionId=null', async () => {
    await importCsv(2028, { omit: ['2028-06-01'] });
    for (const year of [2028, 2029]) {
      await get(`?year=${year}`).expect(200, {
        year,
        versionId: null,
        holidays: [],
      });
    }
  });

  it('回傳目前版本的放假日與名稱，不含補班週六與平日', async () => {
    await importCsv(2026, { holidays: { '2026-10-26': '舊' } });
    const current = await importCsv(2026, {
      holidays: { '2026-12-25': '行憲紀念日' },
      makeupWorkdays: { '2026-10-31': '補班' },
    });
    const body = (await get('?year=2026').expect(200)).body as YearHolidays;
    expect(body.versionId).toBe(current.versionId);
    expect(body.holidays).toContainEqual({
      date: '2026-12-25',
      note: '行憲紀念日',
    });
    expect(body.holidays).toContainEqual({ date: '2026-12-26', note: '' });
    const dates = body.holidays.map((h) => h.date);
    expect(dates).toEqual([...dates].sort());
    for (const d of ['2026-10-26', '2026-10-31', '2026-12-24']) {
      expect(dates).not.toContain(d);
    }
  });

  it.each(['', '?year=', '?year=26', '?year=abc', '?year=2026&x=1'])(
    '%s 回 400',
    async (qs) => {
      const res = await get(qs);
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('code', 'VALIDATION_ERROR');
    },
  );
});
