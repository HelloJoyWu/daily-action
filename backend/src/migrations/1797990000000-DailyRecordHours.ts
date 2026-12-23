import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * M2 每日工作紀錄：
 * - 工時精度改為小數 1 位（M2-D1）。
 * - 新增 version，避免兩個分頁互相覆蓋。
 * - 新增 work_day，每個日期一列，只作為「單日總時數 ≤ 24」的鎖。
 */
export class DailyRecordHours1797990000000 implements MigrationInterface {
  name = 'DailyRecordHours1797990000000';

  public async up(q: QueryRunner): Promise<void> {
    // 不自動捨入既有工時，須由使用者決定
    const rows = (await q.query(
      `SELECT id, date, duration_hour AS hours FROM daily_record
       WHERE duration_hour <> ROUND(duration_hour, 1) ORDER BY date, id`,
    )) as { id: string; date: string; hours: string }[];
    if (rows.length) {
      throw new Error(
        `daily_record 有 ${rows.length} 筆工時超過小數 1 位，請先手動修正再執行 migration：` +
          rows.map((r) => `${r.id}（${r.date}，${r.hours}）`).join('、'),
      );
    }

    await q.query(`
      ALTER TABLE daily_record
        MODIFY duration_hour DECIMAL(3,1) NOT NULL,
        ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1 AFTER content
    `);
    await q.query(`
      CREATE TABLE work_day (
        date  DATE  NOT NULL,
        PRIMARY KEY (date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await q.query(
      `INSERT INTO work_day (date) SELECT DISTINCT date FROM daily_record`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE work_day`);
    await q.query(`
      ALTER TABLE daily_record
        DROP COLUMN version,
        MODIFY duration_hour DECIMAL(4,2) NOT NULL
    `);
  }
}
