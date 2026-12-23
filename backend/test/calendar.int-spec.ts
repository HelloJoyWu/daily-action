/**
 * 月曆與匯出 API 整合測試：真實 MariaDB ＋ 完整 AppModule ＋ HTTP。
 *
 * ⚠️ 會清空 DB_TEST_NAME（預設 worklog_test）資料庫。
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import { API_PREFIX } from '../src/app-setup';
import type { CalendarResponse } from '../src/calendar/calendar.dto';
import { Clock } from '../src/common/clock';
import type { DayResponse } from '../src/daily-record/daily-record.dto';
import type { WorkResponse } from '../src/work/work.dto';
import { createTestApp } from './support/test-app';

const API = `/${API_PREFIX}`;
/** 台灣 2026-10-23（週五） */
const NOW = '2026-10-23T02:00:00.000Z';

let app: NestExpressApplication;
let ds: DataSource;
let ecn: string;
let bom: string;

const http = () => request(app.getHttpServer());
const calendar = async (month = '2026-10') =>
  (await http().get(`${API}/calendar?month=${month}`).expect(200))
    .body as CalendarResponse;
const dayOf = (c: CalendarResponse, date: string) =>
  c.days.find((d) => d.date === date);
const work = async (id: string) =>
  (await http().get(`${API}/works/${id}`).expect(200)).body as WorkResponse;

async function createType(name: string) {
  const res = await http()
    .post(`${API}/work-types`)
    .send({ name, color: '#1E88E5' })
    .expect(201);
  return (res.body as { id: string }).id;
}
async function createWork(title: string, workTypeId = ecn) {
  const res = await http()
    .post(`${API}/works`)
    .send({
      title,
      workTypeId,
      estimatedDurationDays: 5,
      outputModes: ['UPDATE'],
      startDate: null,
    })
    .expect(201);
  return (res.body as WorkResponse).id;
}
/** 透過正式的手動排程 API 指定全部日期 */
async function plan(id: string, ...dates: string[]) {
  const { version } = await work(id);
  const years = [...new Set(dates.map((d) => Number(d.slice(0, 4))))];
  const weekend = (d: string) => [0, 6].includes(new Date(d).getUTCDay());
  await http()
    .put(`${API}/works/${id}/schedule`)
    .send({
      version,
      mode: 'MANUAL',
      dates: dates.map((date) => ({
        date,
        unverifiedConfirmed: true,
        holidayOverride: weekend(date),
      })),
      calendarVersions: years.map((year) => ({ year, versionId: null })),
    })
    .expect(200);
}
async function setStatus(id: string, status: string) {
  const { version } = await work(id);
  await http()
    .patch(`${API}/works/${id}/status`)
    .send({ version, status })
    .expect(200);
}
const record = (
  workId: string,
  date: string,
  durationHours: number,
  content = '內容',
) =>
  http()
    .post(`${API}/daily-records`)
    .send({ workId, date, durationHours, content })
    .expect(201);

beforeAll(async () => {
  ({ app, ds } = await createTestApp());
  jest.spyOn(app.get(Clock), 'now').mockImplementation(() => new Date(NOW));
  ecn = await createType('ECN');
  bom = await createType('BOM');
});

afterAll(async () => {
  await app?.close();
  jest.restoreAllMocks();
});

beforeEach(async () => {
  for (const t of [
    'daily_record',
    'planned_date',
    'work_output_mode',
    'work',
    'work_day',
  ]) {
    await ds.query(`DELETE FROM ${t}`);
  }
});

describe('月曆', () => {
  it('CAL-01、CAL-02：只顯示明確排的日期；取消後該日消失', async () => {
    const id = await createWork('修改 BOM');
    await plan(id, '2026-10-20', '2026-10-22', '2026-10-28');
    const c = await calendar();
    expect(c).toEqual({
      month: '2026-10',
      totalHours: 0,
      unlinkedHours: 0,
      works: [
        {
          id,
          title: '修改 BOM',
          status: 'IN_PROGRESS',
          workTypeId: ecn,
          version: (await work(id)).version,
        },
      ],
      days: ['2026-10-20', '2026-10-22', '2026-10-28'].map((date) => ({
        date,
        plannedWorkIds: [id],
        totalHours: 0,
        recordCount: 0,
        unlinkedHours: 0,
        recordedWorks: [],
      })),
      typeHours: [],
    });
    expect((await work(id)).estimatedDurationDays).toBe(5);

    await plan(id, '2026-10-20', '2026-10-28');
    expect((await calendar()).days.map((d) => d.date)).toEqual([
      '2026-10-20',
      '2026-10-28',
    ]);
  });

  it('CAL-03、CAL-04：完成後保留昨天與今天；重新開啟不恢復明天', async () => {
    const id = await createWork('A');
    await plan(id, '2026-10-22', '2026-10-23', '2026-10-24');
    await setStatus(id, 'COMPLETED');
    const done = await calendar();
    expect(done.days.map((d) => d.date)).toEqual(['2026-10-22', '2026-10-23']);
    expect(done.works[0].status).toBe('COMPLETED');

    await setStatus(id, 'IN_PROGRESS');
    const reopened = await calendar();
    expect(reopened.days).toEqual(done.days);
    expect(reopened.works[0].status).toBe('IN_PROGRESS');
  });

  it('CAL-05：已刪除工作的排程、紀錄、時數與匯出都不出現', async () => {
    const [gone, kept] = [await createWork('刪除'), await createWork('保留')];
    for (const id of [gone, kept]) {
      await plan(id, '2026-10-22');
      await record(id, '2026-10-22', 2);
    }
    const { version } = await work(gone);
    await http().delete(`${API}/works/${gone}`).send({ version }).expect(204);
    const c = await calendar();
    expect(c.works.map((w) => w.id)).toEqual([kept]);
    expect(c.days).toEqual([
      {
        date: '2026-10-22',
        plannedWorkIds: [kept],
        totalHours: 2,
        recordCount: 1,
        unlinkedHours: 0,
        recordedWorks: [{ workId: kept, hours: 2 }],
      },
    ]);
    expect([c.totalHours, c.typeHours]).toEqual([
      2,
      [{ workTypeId: ecn, hours: 2 }],
    ]);
    const csv = await http().get(`${API}/calendar/export?month=2026-10`);
    expect(csv.text).not.toContain('刪除');
  });

  it('CAL-06：不含前後月份；閏年 2 月與跨年', async () => {
    const id = await createWork('A');
    await plan(
      id,
      '2026-09-30',
      '2026-10-01',
      '2026-10-31',
      '2026-11-01',
      '2026-12-31',
      '2027-01-01',
      '2028-02-29',
      '2028-03-01',
    );
    await record(id, '2024-02-29', 1);
    await record(id, '2024-03-01', 1);
    const dates = async (m: string) =>
      (await calendar(m)).days.map((d) => d.date);
    expect(await dates('2026-10')).toEqual(['2026-10-01', '2026-10-31']);
    expect(await dates('2026-12')).toEqual(['2026-12-31']);
    expect(await dates('2027-01')).toEqual(['2027-01-01']);
    expect(await dates('2028-02')).toEqual(['2028-02-29']);
    expect(await dates('2024-02')).toEqual(['2024-02-29']);
  });

  it.each(['1000-01', '9999-12'])('CAL-07、CAL-09：%s 沒有資料', async (m) => {
    expect(await calendar(m)).toEqual({
      month: m,
      totalHours: 0,
      unlinkedHours: 0,
      works: [],
      days: [],
      typeHours: [],
    });
  });

  it.each([
    '',
    '?month=',
    '?month=2026-13',
    '?month=2026-00',
    '?month=2026-1',
    '?month=0999-12',
    '?month=10000-01',
    '?month=2026-10-01',
    '?month=2026-10&month=2026-11',
    '?month=2026-10&x=1',
  ])('CAL-07：參數「%s」回 400', async (query) => {
    for (const path of ['calendar', 'calendar/export']) {
      const res = await http().get(`${API}/${path}${query}`).expect(400);
      expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    }
  });

  it('CAL-08：有紀錄沒排程、有排程沒紀錄，互不推算', async () => {
    const [a, b] = [await createWork('A'), await createWork('B')];
    await plan(a, '2026-10-22');
    await record(b, '2026-10-22', 1);
    expect((await calendar()).days).toEqual([
      {
        date: '2026-10-22',
        plannedWorkIds: [a],
        totalHours: 1,
        recordCount: 1,
        unlinkedHours: 0,
        recordedWorks: [{ workId: b, hours: 1 }],
      },
    ]);
  });

  it('SUM-01：同工作同日 0.1＋0.2＋0.3 為 0.6', async () => {
    const id = await createWork('A');
    for (const h of [0.1, 0.2, 0.3]) await record(id, '2026-10-23', h);
    const c = await calendar();
    expect(dayOf(c, '2026-10-23')?.recordedWorks).toEqual([
      { workId: id, hours: 0.6 },
    ]);
    expect([c.totalHours, c.typeHours[0].hours]).toEqual([0.6, 0.6]);
  });

  it('SUM-02、SUM-03：各種加總一致，且每日與單日檢視相同', async () => {
    const [a, b, c] = [
      await createWork('A'),
      await createWork('B', bom),
      await createWork('C'),
    ];
    await plan(c, '2026-10-20', '2026-10-21');
    await record(a, '2026-10-20', 0.7);
    await record(b, '2026-10-20', 1.1);
    await record(b, '2026-10-21', 7.3);
    await record(c, '2026-10-22', 0.2);
    const month = await calendar();
    expect(month.totalHours).toBe(9.3);
    expect(month.typeHours).toEqual([
      { workTypeId: bom, hours: 8.4 },
      { workTypeId: ecn, hours: 0.9 },
    ]);
    expect(month.works.map((w) => w.id)).toEqual([a, b, c]);
    for (const d of month.days) {
      const view = (
        await http().get(`${API}/daily-records?date=${d.date}`).expect(200)
      ).body as DayResponse;
      expect(d.totalHours).toBe(view.totalHours);
      expect(d.plannedWorkIds).toEqual(view.plannedWorks.map((w) => w.id));
    }
  });
});

describe('匯出', () => {
  const get = (month = '2026-10') =>
    http().get(`${API}/calendar/export?month=${month}`).expect(200);

  it('EXP-01、EXP-02：一筆紀錄一列，依日期排序，只含該月', async () => {
    const [a, b] = [await createWork('A, "甲"'), await createWork('B', bom)];
    await plan(a, '2026-10-05');
    await record(b, '2026-10-22', 1.5, '第一行\n第二行');
    await record(a, '2026-10-01', 2, '- 改料號');
    await record(a, '2026-10-22', 0.1, '確認');
    await record(a, '2026-09-30', 1, '上個月');
    const res = await get();
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="work-records-2026-10.csv"',
    );
    expect(res.text).toBe(
      '\uFEFF日期,工作,工作類型,時數,工作內容\r\n' +
        `2026-10-01,"A, ""甲""",ECN,2,'- 改料號\r\n` +
        '2026-10-22,B,BOM,1.5,"第一行\n第二行"\r\n' +
        '2026-10-22,"A, ""甲""",ECN,0.1,確認\r\n',
    );
  });

  it('EXP-03：沒有紀錄的月份只有標題列', async () => {
    expect((await get('2020-01')).text).toBe(
      '\uFEFF日期,工作,工作類型,時數,工作內容\r\n',
    );
  });
});

it('DRAG-01：以月曆的 version 改期；其他日期與紀錄不變，過期版本被拒絕', async () => {
  const id = await createWork('A');
  await plan(id, '2026-10-26', '2026-10-28');
  await record(id, '2026-10-23', 1);
  const { version } = (await calendar()).works[0];
  const move = () =>
    http()
      .put(`${API}/works/${id}/schedule`)
      .send({
        version,
        mode: 'MANUAL',
        dates: [
          { date: '2026-10-28' },
          { date: '2026-10-27', unverifiedConfirmed: true },
        ],
        calendarVersions: [{ year: 2026, versionId: null }],
      });
  const kept = () =>
    ds.query<unknown[]>(
      `SELECT * FROM planned_date WHERE date = '2026-10-28' AND state = 'ACTIVE'`,
    );
  const before = [await kept(), await ds.query('SELECT * FROM daily_record')];
  await move().expect(200);
  expect([await kept(), await ds.query('SELECT * FROM daily_record')]).toEqual(
    before,
  );
  const after = await calendar();
  expect(after.days.map((d) => d.date)).toEqual([
    '2026-10-23',
    '2026-10-27',
    '2026-10-28',
  ]);
  const stale = await move().expect(409);
  expect(stale.body).toMatchObject({ code: 'VERSION_CONFLICT' });
  expect(await calendar()).toEqual(after);
});
