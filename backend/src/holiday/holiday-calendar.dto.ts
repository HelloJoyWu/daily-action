import { IsInt, Max, Min } from 'class-validator';
import { QueryInt } from '../common/pagination';

export class HolidayQueryDto {
  @QueryInt()
  @IsInt()
  @Min(1000)
  @Max(9999)
  year!: number;
}

export interface YearHolidays {
  year: number;
  /** 目前啟用的完整版本；null 代表缺資料，holidays 必為空 */
  versionId: string | null;
  /** 官方標示放假的日期（含週末），note 為官方備註，例如國定假日名稱 */
  holidays: { date: string; note: string }[];
}
