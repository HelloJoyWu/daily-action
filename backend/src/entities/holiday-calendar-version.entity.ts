import { Column, Entity, OneToMany, PrimaryColumn } from 'typeorm';
import { HolidayCalendarDay } from './holiday-calendar-day.entity';

/**
 * 官方假日資料的一次匯入（版本化，交接單 2.3）。
 * - 同一年度可有多個版本；每年最多一個 is_active（生成欄位 active_year + 唯一索引）。
 * - 只有 is_complete = true 的版本可以被啟用，才算「該年度有完整官方資料」。
 * - (year, checksum) 唯一：重複匯入同一份檔案不會產生新版本。
 */
@Entity({ name: 'holiday_calendar_version' })
export class HolidayCalendarVersion {
  @PrimaryColumn({ type: 'char', length: 36 })
  id!: string;

  @Column({ type: 'smallint', unsigned: true })
  year!: number;

  @Column({ name: 'source_name', type: 'varchar', length: 200 })
  sourceName!: string;

  @Column({ name: 'source_url', type: 'varchar', length: 500, nullable: true })
  sourceUrl!: string | null;

  @Column({ name: 'source_file_name', type: 'varchar', length: 255 })
  sourceFileName!: string;

  /** 使用者下載官方檔案的時間（取得時間） */
  @Column({ name: 'fetched_at', type: 'datetime', precision: 3 })
  fetchedAt!: Date;

  @Column({ name: 'checksum_sha256', type: 'char', length: 64 })
  checksumSha256!: string;

  @Column({ name: 'day_count', type: 'smallint', unsigned: true })
  dayCount!: number;

  @Column({ name: 'coverage_start', type: 'date' })
  coverageStart!: string;

  @Column({ name: 'coverage_end', type: 'date' })
  coverageEnd!: string;

  @Column({ name: 'is_complete', type: 'boolean' })
  isComplete!: boolean;

  @Column({ name: 'is_active', type: 'boolean', default: false })
  isActive!: boolean;

  @Column({ name: 'imported_at', type: 'datetime', precision: 3 })
  importedAt!: Date;

  @OneToMany(() => HolidayCalendarDay, (d) => d.version)
  days?: HolidayCalendarDay[];
}
