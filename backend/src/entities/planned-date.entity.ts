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
import { HolidayCalendarVersion } from './holiday-calendar-version.entity';
import { Work } from './work.entity';

export enum PlannedDateState {
  ACTIVE = 'ACTIVE',
  CANCELLED = 'CANCELLED',
}

export enum PlannedDateSource {
  /** 由自動排程（排除週末與官方假日）產生，經使用者預覽確認後儲存 */
  AUTO = 'AUTO',
  /** 使用者手動指定 */
  MANUAL = 'MANUAL',
}

export enum PlannedDateCancelReason {
  /** 完成工作時取消台灣今日之後的日期（DEC-02） */
  WORK_COMPLETED = 'WORK_COMPLETED',
  /** 使用者在排程操作中移除 */
  USER_REMOVED = 'USER_REMOVED',
}

/**
 * 預計工作日期。計畫日期的唯一權威資料（交接單 2.1），月曆不得用 startDate + 天數推算。
 *
 * 同一 Work 同一日期最多一筆 ACTIVE：以 MariaDB 生成欄位 active_date 搭配唯一索引實作
 * （MariaDB 不支援 partial index）。CANCELLED 紀錄保留作為歷史，不會被重新啟用（DEC-03d）。
 */
@Entity({ name: 'planned_date' })
@Index('ix_planned_date_date_state', ['date', 'state'])
export class PlannedDate {
  @PrimaryColumn({ type: 'char', length: 36 })
  id!: string;

  @Column({ name: 'work_id', type: 'char', length: 36 })
  workId!: string;

  @ManyToOne(() => Work, (w) => w.plannedDates, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'work_id' })
  work?: Work;

  @Column({ type: 'date' })
  date!: string;

  @Column({
    type: 'enum',
    enum: PlannedDateState,
    default: PlannedDateState.ACTIVE,
  })
  state!: PlannedDateState;

  @Column({ type: 'enum', enum: PlannedDateSource })
  source!: PlannedDateSource;

  /**
   * 使用者已明確確認：此 Work 在這個非工作日（週末／國定假日／補假／補班週六）仍要排程。
   * 只影響這一筆，不改變其他 Work 的工作日判斷（交接單 2.3）。
   */
  @Column({ name: 'holiday_override', type: 'boolean', default: false })
  holidayOverride!: boolean;

  /**
   * 使用者已明確確認：儲存時缺少該年度完整官方假日資料，此日期「未經官方假日資料驗證」（DEC-04b）。
   */
  @Column({ name: 'unverified_confirmed', type: 'boolean', default: false })
  unverifiedConfirmed!: boolean;

  /** 儲存時用來驗證的假日資料版本；新版本匯入不會回頭改寫已存排程 */
  @Column({
    name: 'calendar_version_id',
    type: 'char',
    length: 36,
    nullable: true,
  })
  calendarVersionId!: string | null;

  @ManyToOne(() => HolidayCalendarVersion, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'calendar_version_id' })
  calendarVersion?: HolidayCalendarVersion | null;

  @Column({
    name: 'cancel_reason',
    type: 'enum',
    enum: PlannedDateCancelReason,
    nullable: true,
  })
  cancelReason!: PlannedDateCancelReason | null;

  @Column({
    name: 'cancelled_at',
    type: 'datetime',
    precision: 3,
    nullable: true,
  })
  cancelledAt!: Date | null;

  /** 生成欄位（唯讀），僅用於唯一索引 */
  @Column({
    name: 'active_date',
    type: 'date',
    nullable: true,
    insert: false,
    update: false,
    select: false,
  })
  activeDate?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'datetime', precision: 3 })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime', precision: 3 })
  updatedAt!: Date;
}
