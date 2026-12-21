import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Work } from './work.entity';

/**
 * REQ-003 每日實際工作紀錄。
 * - 同一 Work 同一天允許多筆（原 V1.1 規格已確認），因此 (work_id, date) 不設唯一。
 * - durationHour：DECIMAL(4,2)，資料庫約束 0 < 值 ≤ 24。
 *   「同一天所有未刪除工作的總和 ≤ 24」屬跨列規則，於 M2 在服務層以交易＋鎖實作。
 *   【待 SA 確認】小數精度（目前允許到小數 2 位，例如 0.25）。
 * - 排程增減、完成、重新開啟都不會移動或改寫 DailyRecord（PO-14）。
 */
@Entity({ name: 'daily_record' })
@Index('ix_daily_record_date', ['date'])
@Index('ix_daily_record_work_date', ['workId', 'date'])
export class DailyRecord {
  @PrimaryColumn({ type: 'char', length: 36 })
  id!: string;

  @Column({ name: 'work_id', type: 'char', length: 36 })
  workId!: string;

  @ManyToOne(() => Work, (w) => w.dailyRecords, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'work_id' })
  work?: Work;

  @Column({ type: 'date' })
  date!: string;

  @Column({
    name: 'duration_hour',
    type: 'decimal',
    precision: 4,
    scale: 2,
    transformer: {
      to: (v: number) => v,
      from: (v: string | null) => (v === null ? null : Number(v)),
    },
  })
  durationHour!: number;

  @Column({ type: 'text' })
  content!: string;

  @CreateDateColumn({ name: 'created_at', type: 'datetime', precision: 3 })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime', precision: 3 })
  updatedAt!: Date;
}
