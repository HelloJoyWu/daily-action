import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { HolidayCalendarVersion } from './holiday-calendar-version.entity';

/** 官方辦公日曆的一天 */
@Entity({ name: 'holiday_calendar_day' })
export class HolidayCalendarDay {
  @PrimaryColumn({ name: 'version_id', type: 'char', length: 36 })
  versionId!: string;

  @PrimaryColumn({ type: 'date' })
  date!: string;

  /** 官方資料「是否放假」：true = 放假（含週末、國定假日、補假）；false = 上班（含補班週六） */
  @Column({ name: 'is_holiday', type: 'boolean' })
  isHoliday!: boolean;

  @Column({ type: 'varchar', length: 100, default: '' })
  note!: string;

  @ManyToOne(() => HolidayCalendarVersion, (v) => v.days, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'version_id' })
  version?: HolidayCalendarVersion;
}
