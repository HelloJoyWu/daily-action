import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { Work } from './work.entity';

/**
 * REQ-003 每日實際工作紀錄。
 * - 同一 Work 同一天允許多筆（原 V1.1 規格已確認），因此 (work_id, date) 不設唯一。
 * - durationHours：小數 1 位（M2-D1），資料庫約束 0 < 值 ≤ 24。
 *   「同一天所有未刪除工作的總和 ≤ 24」屬跨列規則，由 DailyRecordService 以交易＋鎖保證。
 * - 排程增減、完成、重新開啟都不會移動或改寫 DailyRecord（PO-14）。
 */
@Entity({ name: 'daily_record' })
@Index('ix_daily_record_date', ['date'])
@Index('ix_daily_record_work_date', ['workId', 'date'])
export class DailyRecord {
  @PrimaryColumn({ type: 'char', length: 36 })
  id!: string;

  /** null 代表未關聯工作（CR-02）；與「所屬工作已刪除」不同，後者仍保留 id */
  @Column({ name: 'work_id', type: 'char', length: 36, nullable: true })
  workId!: string | null;

  @ManyToOne(() => Work, (w) => w.dailyRecords, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'work_id' })
  work?: Work | null;

  @Column({ type: 'date' })
  date!: string;

  @Column({
    name: 'duration_hour',
    type: 'decimal',
    precision: 3,
    scale: 1,
    transformer: {
      to: (v: number) => v,
      from: (v: string | null) => (v === null ? null : Number(v)),
    },
  })
  durationHours!: number;

  @Column({ type: 'text' })
  content!: string;

  /** 樂觀鎖，防止兩個分頁同時修改同一筆紀錄 */
  @VersionColumn({ type: 'int', unsigned: true })
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'datetime', precision: 3 })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime', precision: 3 })
  updatedAt!: Date;
}
