import { MigrationInterface, QueryRunner } from 'typeorm';

/** CR-2026-12-23-01：每日紀錄可以不關聯工作。外鍵與既有關聯保留不變 */
export class OptionalRecordWork1798010000000 implements MigrationInterface {
  name = 'OptionalRecordWork1798010000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE daily_record MODIFY work_id CHAR(36) NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // 不自動刪除或指派工作，須由使用者決定
    const rows = (await q.query(
      `SELECT id, date FROM daily_record WHERE work_id IS NULL ORDER BY date, id`,
    )) as { id: string; date: string }[];
    if (rows.length) {
      throw new Error(
        `daily_record 有 ${rows.length} 筆未關聯工作的紀錄，請先關聯工作或刪除再回復：` +
          rows.map((r) => `${r.id}（${r.date}）`).join('、'),
      );
    }
    await q.query(`ALTER TABLE daily_record MODIFY work_id CHAR(36) NOT NULL`);
  }
}
