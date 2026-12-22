import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsUUID,
  Max,
  Min,
  ValidateBy,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../common/pagination';
import { IfProvided, IsBusinessDate } from '../common/validation';
import {
  PlannedDate,
  PlannedDateCancelReason,
  PlannedDateSource,
  PlannedDateState,
} from '../entities/planned-date.entity';
import {
  MAX_ESTIMATED_DAYS,
  VersionDto,
  type WorkResponse,
} from '../work/work.dto';
import type { CalendarVersionRef } from './auto-schedule';

const MAX_DATES = 65535;

/** 每個項目都是指定類別，且 key 不重複（以 Set 比對，65535 筆也不會變慢） */
const UniqueItems = (cls: () => new () => object, key: string) =>
  ValidateBy({
    name: 'uniqueItems',
    validator: {
      validate: (items: unknown) =>
        Array.isArray(items) &&
        items.every((i) => i instanceof cls()) &&
        new Set(items.map((i: Record<string, unknown>) => i[key])).size ===
          items.length,
      defaultMessage: (args) =>
        `${args?.property} 的每個項目必須是物件，且 ${key} 不可重複`,
    },
  });

export class SchedulePreviewDto extends VersionDto {
  @IsBusinessDate()
  startDate!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_ESTIMATED_DAYS)
  estimatedDurationDays!: number;
}

export class ScheduleDateDto {
  @IsBusinessDate()
  date!: string;

  /** 使用者已確認：非工作日仍要排 */
  @IfProvided()
  @IsBoolean()
  holidayOverride: boolean = false;

  /** 使用者已確認：該年度沒有官方假日資料可驗證 */
  @IfProvided()
  @IsBoolean()
  unverifiedConfirmed: boolean = false;
}

export class CalendarVersionDto {
  @IsInt()
  @Min(1000)
  @Max(9999)
  year!: number;

  /** null 代表畫面顯示時該年度沒有完整資料 */
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  versionId!: string | null;
}

export class SaveScheduleDto extends VersionDto {
  @IsEnum(PlannedDateSource)
  mode!: PlannedDateSource;

  @IsArray()
  @ArrayMaxSize(MAX_DATES)
  @UniqueItems(() => ScheduleDateDto, 'date')
  @ValidateNested({ each: true })
  @Type(() => ScheduleDateDto)
  dates!: ScheduleDateDto[];

  @IsArray()
  @ArrayMaxSize(9000)
  @UniqueItems(() => CalendarVersionDto, 'year')
  @ValidateNested({ each: true })
  @Type(() => CalendarVersionDto)
  calendarVersions!: CalendarVersionDto[];

  /** 僅 AUTO：與預覽相同的起始日 */
  @IfProvided()
  @IsBusinessDate()
  startDate?: string;

  /** 僅 AUTO：與預覽相同的天數 */
  @IfProvided()
  @IsInt()
  @Min(1)
  @Max(MAX_ESTIMATED_DAYS)
  estimatedDurationDays?: number;
}

export class ScheduleQueryDto extends PageQueryDto {
  @IsIn([...Object.values(PlannedDateState), 'ALL'])
  state: PlannedDateState | 'ALL' = PlannedDateState.ACTIVE;
}

export interface PlannedDateResponse {
  id: string;
  date: string;
  state: PlannedDateState;
  source: PlannedDateSource;
  holidayOverride: boolean;
  unverifiedConfirmed: boolean;
  calendarVersionId: string | null;
  cancelReason: PlannedDateCancelReason | null;
  cancelledAt: Date | null;
}

export interface SchedulePreviewResponse {
  workId: string;
  version: number;
  startDate: string;
  estimatedDurationDays: number;
  dates: string[];
  /** 早於 startDate 而保留的日期（M1-D3） */
  retainedDates: string[];
  /** 儲存後會被取消的日期；source 讓畫面標示手動加入的日期 */
  cancelDates: { date: string; source: PlannedDateSource }[];
  calendarVersions: CalendarVersionRef[];
}

export interface SaveScheduleResponse {
  work: WorkResponse;
  activePlannedDates: PlannedDateResponse[];
}

export function toPlannedDateResponse(p: PlannedDate): PlannedDateResponse {
  return {
    id: p.id,
    date: p.date,
    state: p.state,
    source: p.source,
    holidayOverride: p.holidayOverride,
    unverifiedConfirmed: p.unverifiedConfirmed,
    calendarVersionId: p.calendarVersionId,
    cancelReason: p.cancelReason,
    cancelledAt: p.cancelledAt,
  };
}
