import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { DailyRecord } from './daily-record.entity';
import { PlannedDate } from './planned-date.entity';
import { WorkOutputMode } from './work-output-mode.entity';
import { WorkType } from './work-type.entity';

export enum WorkStatus {
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
}

/**
 * REQ-002 工作。
 *
 * 欄位語意（依 V1.1 PO 決策交接單 2.1）：
 * - estimatedDurationDays：原始預估天數。排程增減、完成取消都不得覆寫（DEC-03a）。
 * - startDate：使用者輸入的「候選開始日」，可為 null（DEC-01）。
 *   它只作為自動排程預覽的起點，不代表實際排程；
 *   最早有效排程日（firstPlannedDate）一律由 PlannedDate 衍生，不存在此表。
 * - plannedDateCount / hasSchedule / firstPlannedDate：由 PlannedDate(ACTIVE) 查詢衍生，不是實體欄位。
 * - deletedAt：軟刪除。已刪除工作的 DailyRecord 不計入每日 24h 總量（原規格規則）。
 */
@Entity({ name: 'work' })
export class Work {
  @PrimaryColumn({ type: 'char', length: 36 })
  id!: string;

  @Column({ name: 'work_type_id', type: 'char', length: 36 })
  workTypeId!: string;

  @ManyToOne(() => WorkType, (t) => t.works, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'work_type_id' })
  workType?: WorkType;

  @Column({ type: 'varchar', length: 200 })
  title!: string;

  @Column({ name: 'start_date', type: 'date', nullable: true })
  startDate!: string | null;

  @Column({ name: 'estimated_duration_days', type: 'smallint', unsigned: true })
  estimatedDurationDays!: number;

  @Column({
    type: 'enum',
    enum: WorkStatus,
    default: WorkStatus.IN_PROGRESS,
  })
  status!: WorkStatus;

  @Column({
    name: 'completed_at',
    type: 'datetime',
    precision: 3,
    nullable: true,
  })
  completedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'datetime', precision: 3 })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime', precision: 3 })
  updatedAt!: Date;

  @DeleteDateColumn({
    name: 'deleted_at',
    type: 'datetime',
    precision: 3,
    nullable: true,
  })
  deletedAt!: Date | null;

  /** 樂觀鎖，防止兩個分頁同時修改同一筆工作 */
  @VersionColumn({ type: 'int', unsigned: true })
  version!: number;

  @OneToMany(() => WorkOutputMode, (m) => m.work, { cascade: true })
  outputModes?: WorkOutputMode[];

  @OneToMany(() => PlannedDate, (p) => p.work)
  plannedDates?: PlannedDate[];

  @OneToMany(() => DailyRecord, (r) => r.work)
  dailyRecords?: DailyRecord[];
}
