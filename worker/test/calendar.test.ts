/** 移植自 backend/test 的 calendar、unlinked-record 整合測試與 CSV 單元測試 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { toCsv } from '../src/records-csv.ts';
import { expectStatus, startApp, type App } from './support/harness.ts';

/** 台灣 2026-10-23（週五） */
const NOW = Date.parse('2026-10-23T02:00:00.000Z');
const HEADER = '\uFEFF日期,工作,工作類型,時數,工作內容\r\n';
let app: App;
let ecn: string;
let bom: string;
let tick = 0;

/** 每次操作的時間都不同，建立順序才明確 */
const next = () =>
  (app.state.now = new Date(NOW + tick++ * 1000).toISOString());
const calendar = async (month = '2026-10') =>
  expectStatus(await app.get(`/calendar?month=${month}`), 200).body;
const csv = async (month = '2026-10') =>
  expectStatus(await app.get(`/calendar/export?month=${month}`), 200).text;
const datesOf = async (month?: string) =>
  (await calendar(month)).days.map((d: { date: string }) => d.date);
const work = async (id: string) =>
  expectStatus(await app.get(`/works/${id}`), 200).body;
async function createType(name: string) {
  const res = await app.post('/work-types', { name, color: '#1E88E5' });
  return expectStatus(res, 201).body.id as string;
}
async function createWork(title: string, workTypeId = ecn) {
  next();
  const res = await app.post('/works', {
    title,
    workTypeId,
    estimatedDurationDays: 5,
    outputModes: ['UPDATE'],
  });
  return expectStatus(res, 201).body.id as string;
}
/** 透過正式的手動排程 API 指定全部日期 */
async function plan(id: string, ...dates: string[]) {
  const years = [...new Set(dates.map((d) => Number(d.slice(0, 4))))];
  const res = await app.put(`/works/${id}/schedule`, {
    version: (await work(id)).version,
    mode: 'MANUAL',
    dates: dates.map((date) => ({
      date,
      unverifiedConfirmed: true,
      holidayOverride: [0, 6].includes(new Date(date).getUTCDay()),
    })),
    calendarVersions: years.map((year) => ({ year, versionId: null })),
  });
  expectStatus(res, 200);
}
async function setStatus(id: string, status: string) {
  const { version } = await work(id);
  expectStatus(
    await app.patch(`/works/${id}/status`, { version, status }),
    200,
  );
}
async function record(
  workId: string | null,
  date: string,
  durationHours: number,
  content = '內容',
) {
  next();
  const res = await app.post('/daily-records', {
    workId,
    date,
    durationHours,
    content,
  });
  return expectStatus(res, 201).body;
}
const remove = async (id: string) =>
  expectStatus(
    await app.del(`/works/${id}`, { version: (await work(id)).version }),
    204,
  );

beforeAll(async () => {
  app = await startApp(['amy']);
  next();
  ecn = await createType('ECN');
  bom = await createType('BOM');
});
afterAll(() => app?.stop());
beforeEach(async () => {
  next();
  for (const t of ['daily_record', 'planned_date', 'work'])
    await app.query(`DELETE FROM ${t}`);
});

describe('月曆', () => {
  it('CAL-01、CAL-02：只顯示明確排的日期；取消後該日消失', async () => {
    const id = await createWork('修改 BOM');
    await plan(id, '2026-10-20', '2026-10-22', '2026-10-28');
    expect(await calendar()).toEqual({
      month: '2026-10',
      totalHours: 0,
      unlinkedHours: 0,
      works: [
        {
          id,
          title: '修改 BOM',
          status: 'IN_PROGRESS',
          workTypeId: ecn,
          version: 2,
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
    await plan(id, '2026-10-20', '2026-10-28');
    expect(await datesOf()).toEqual(['2026-10-20', '2026-10-28']);
  });

  it('CAL-03、CAL-04：完成後保留昨天與今天；重新開啟不恢復明天', async () => {
    const id = await createWork('A');
    await plan(id, '2026-10-22', '2026-10-23', '2026-10-24');
    await setStatus(id, 'COMPLETED');
    const done = await calendar();
    expect(await datesOf()).toEqual(['2026-10-22', '2026-10-23']);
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
    await remove(gone);
    const c = await calendar();
    expect(c.works.map((w: { id: string }) => w.id)).toEqual([kept]);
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
    expect(await csv()).not.toContain('刪除');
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
    expect(await datesOf('2026-10')).toEqual(['2026-10-01', '2026-10-31']);
    expect(await datesOf('2026-12')).toEqual(['2026-12-31']);
    expect(await datesOf('2027-01')).toEqual(['2027-01-01']);
    expect(await datesOf('2028-02')).toEqual(['2028-02-29']);
    expect(await datesOf('2024-02')).toEqual(['2024-02-29']);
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
      const res = await app.get(`/${path}${query}`);
      expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  it('CAL-08：有紀錄沒排程、有排程沒紀錄，互不推算；依日期排序', async () => {
    const [a, b] = [await createWork('A'), await createWork('B')];
    await plan(a, '2026-10-22');
    await record(b, '2026-10-22', 1);
    await record(b, '2026-10-05', 1);
    const { days } = await calendar();
    expect(days.map((d: { date: string }) => d.date)).toEqual([
      '2026-10-05',
      '2026-10-22',
    ]);
    expect(days[1]).toEqual({
      date: '2026-10-22',
      plannedWorkIds: [a],
      totalHours: 1,
      recordCount: 1,
      unlinkedHours: 0,
      recordedWorks: [{ workId: b, hours: 1 }],
    });
  });

  it('SUM-01：同工作同日 0.1＋0.2＋0.3 為 0.6', async () => {
    const id = await createWork('A');
    for (const h of [0.1, 0.2, 0.3]) await record(id, '2026-10-23', h);
    const c = await calendar();
    expect(c.days[0]).toMatchObject({
      recordCount: 3,
      totalHours: 0.6,
      recordedWorks: [{ workId: id, hours: 0.6 }],
    });
    expect([c.totalHours, c.typeHours[0].hours]).toEqual([0.6, 0.6]);
  });

  it('SUM-02、SUM-03：各種加總一致，且每日與單日檢視相同', async () => {
    const [a, b, c] = [
      await createWork('A'),
      await createWork('B', bom),
      await createWork('C'),
    ];
    await plan(c!, '2026-10-20', '2026-10-21');
    await plan(a!, '2026-10-20');
    await record(b!, '2026-10-20', 1.1);
    await record(a!, '2026-10-20', 0.7);
    await record(b!, '2026-10-21', 7.3);
    await record(c!, '2026-10-22', 0.2);
    const month = await calendar();
    expect(month.totalHours).toBe(9.3);
    expect(month.typeHours).toEqual([
      { workTypeId: bom, hours: 8.4 },
      { workTypeId: ecn, hours: 0.9 },
    ]);
    // 工作一律依建立順序，不受排程或紀錄的先後影響
    expect(month.works.map((w: { id: string }) => w.id)).toEqual([a, b, c]);
    expect(month.days[0].plannedWorkIds).toEqual([a, c]);
    expect(
      month.days[0].recordedWorks.map((r: { workId: string }) => r.workId),
    ).toEqual([a, b]);
    for (const d of month.days) {
      const { body } = await app.get(`/daily-records?date=${d.date}`);
      expect(d.totalHours).toBe(body.totalHours);
      expect(d.plannedWorkIds).toEqual(
        body.plannedWorks.map((w: { id: string }) => w.id),
      );
    }
  });

  it('同一天的工作一律依建立順序，與編號無關', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await createWork(`W${i}`));
    for (const id of ids.toReversed()) {
      await plan(id, '2026-10-20');
      await record(id, '2026-10-20', 1);
    }
    const { works, days } = await calendar();
    expect(works.map((w: { id: string }) => w.id)).toEqual(ids);
    expect(days[0].plannedWorkIds).toEqual(ids);
    expect(
      days[0].recordedWorks.map((r: { workId: string }) => r.workId),
    ).toEqual(ids);
  });

  it('時數相同的類型依編號排序', async () => {
    await record(await createWork('A'), '2026-10-20', 1);
    await record(await createWork('B', bom), '2026-10-20', 1);
    const ids = (await calendar()).typeHours.map(
      (t: { workTypeId: string }) => t.workTypeId,
    );
    expect(ids).toEqual([ecn, bom].sort());
  });

  it('SUM-04：混合多種類型與未關聯，逐筆計數', async () => {
    const [a, b] = [await createWork('A'), await createWork('B', bom)];
    await record(a, '2026-10-20', 0.1);
    await record(a, '2026-10-20', 0.2);
    await record(b, '2026-10-20', 2);
    await record(null, '2026-10-20', 0.2);
    await record(null, '2026-10-20', 0.1);
    await record(null, '2026-10-21', 0.7);
    expect(await calendar()).toMatchObject({
      totalHours: 3.3,
      unlinkedHours: 1,
      works: [{ id: a }, { id: b }],
      days: [
        {
          totalHours: 2.6,
          recordCount: 5,
          unlinkedHours: 0.3,
          recordedWorks: [
            { workId: a, hours: 0.3 },
            { workId: b, hours: 2 },
          ],
        },
        {
          totalHours: 0.7,
          recordCount: 1,
          unlinkedHours: 0.7,
          recordedWorks: [],
        },
      ],
      typeHours: [
        { workTypeId: bom, hours: 2 },
        { workTypeId: ecn, hours: 0.3 },
      ],
    });
  });

  it('DEL-01：已刪除工作的紀錄維持隱藏，不會變成未關聯', async () => {
    const id = await createWork('已刪除');
    await record(id, '2026-10-23', 20);
    const visible = await record(null, '2026-10-23', 1, '看得到');
    await remove(id);
    expect(await calendar()).toMatchObject({
      totalHours: 1,
      unlinkedHours: 1,
      works: [],
      days: [{ recordCount: 1, unlinkedHours: 1 }],
    });
    expect(await csv()).toBe(`${HEADER}2026-10-23,未關聯工作,,1,看得到\r\n`);
    // 隱藏的 20 小時不佔上限
    const res = await app.patch(`/daily-records/${visible.id}`, {
      version: 1,
      durationHours: 24,
    });
    expect(res.status).toBe(200);
  });

  it('DRAG-01：以月曆的 version 改期；過期版本被拒絕', async () => {
    const id = await createWork('A');
    await plan(id, '2026-10-26', '2026-10-28');
    const { version } = (await calendar()).works[0];
    const move = () =>
      app.put(`/works/${id}/schedule`, {
        version,
        mode: 'MANUAL',
        dates: [
          { date: '2026-10-28' },
          { date: '2026-10-27', unverifiedConfirmed: true },
        ],
        calendarVersions: [{ year: 2026, versionId: null }],
      });
    expectStatus(await move(), 200);
    const after = await calendar();
    expect(await datesOf()).toEqual(['2026-10-27', '2026-10-28']);
    expect((await move()).body.code).toBe('VERSION_CONFLICT');
    expect(await calendar()).toEqual(after);
  });
});

describe('匯出', () => {
  it('EXP-01、EXP-02、CSV-01：一筆紀錄一列，依日期排序，只含該月', async () => {
    const [a, b] = [await createWork('A, "甲"'), await createWork('B', bom)];
    await plan(a, '2026-10-05');
    await record(b, '2026-10-22', 1.5, '第一行\n第二行');
    await record(a, '2026-10-01', 2, '- 改料號');
    await record(a, '2026-10-22', 0.1, '確認');
    await record(null, '2026-10-22', 0.5, '- 說明,"引號"');
    await record(a, '2026-09-30', 1, '上個月');
    // 下載連結不能帶標頭，用參數說明替誰下載
    const res = await app.get('/calendar/export?month=2026-10&worklogUser=amy');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="work-records-2026-10.csv"',
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text =
      HEADER +
      `2026-10-01,"A, ""甲""",ECN,2,'- 改料號\r\n` +
      '2026-10-22,B,BOM,1.5,"第一行\n第二行"\r\n' +
      '2026-10-22,"A, ""甲""",ECN,0.1,確認\r\n' +
      `2026-10-22,未關聯工作,,0.5,"'- 說明,""引號"""\r\n`;
    expect(res.text).toBe(text);
  });

  it('EXP-03：沒有紀錄的月份只有標題列', async () => {
    expect(await csv('2020-01')).toBe(HEADER);
  });
});

describe('toCsv', () => {
  it.each(['=1+1', '+1', '- 改料號', '@SUM(A1)', '\t=1'])(
    '%j 不會被當成公式',
    (text) => {
      expect(toCsv([[text]])).toBe(`\uFEFF'${text}\r\n`);
    },
  );
  it('公式開頭又有逗號時，兩種處理都套用；數字不加引號', () => {
    expect(toCsv([['=A1,"x"', 1.5]])).toBe('\uFEFF"\'=A1,""x""",1.5\r\n');
  });
});
