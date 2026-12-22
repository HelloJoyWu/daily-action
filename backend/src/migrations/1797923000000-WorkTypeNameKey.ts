import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 工作類型名稱唯一性改為「只忽略大小寫」（M1 契約、技術評審 R1）。
 *
 * 原本的唯一鍵使用 utf8mb4_unicode_ci，會把 ECN／ＥＣＮ、Resume／Résumé、
 * 工作😀／工作😁 等不同名稱視為重複。改以 LOWER(name) 的二進位比較建立唯一鍵。
 */
export class WorkTypeNameKey1797923000000 implements MigrationInterface {
  name = 'WorkTypeNameKey1797923000000';

  public async up(q: QueryRunner): Promise<void> {
    // 前後有空白的既有名稱不自動改寫，修剪後可能與其他名稱碰撞，須由使用者決定
    const rows = (await q.query(`SELECT id, name FROM work_type`)) as {
      id: string;
      name: string;
    }[];
    const untrimmed = rows.filter((r) => r.name !== r.name.trim());
    if (untrimmed.length) {
      throw new Error(
        `work_type 有 ${untrimmed.length} 筆名稱前後含空白，請先手動修正再執行 migration：` +
          untrimmed.map((r) => `${r.id}=${JSON.stringify(r.name)}`).join(', '),
      );
    }

    await q.query(`
      ALTER TABLE work_type
        ADD COLUMN name_key VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
          AS (LOWER(name)) PERSISTENT,
        DROP INDEX uq_work_type_name,
        ADD UNIQUE KEY uq_work_type_name_key (name_key)
    `);
  }

  /** 若已建立舊規則視為重複的名稱（例如 ECN 與 ＥＣＮ），回復會因唯一鍵衝突而失敗 */
  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE work_type
        DROP INDEX uq_work_type_name_key,
        DROP COLUMN name_key,
        ADD UNIQUE KEY uq_work_type_name (name)
    `);
  }
}
