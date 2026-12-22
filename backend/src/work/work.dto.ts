import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { PageQueryDto } from '../common/pagination';
import { IfProvided, IsBusinessDate, IsText, Trim } from '../common/validation';
import { OutputMode } from '../entities/work-output-mode.entity';
import { WorkStatus } from '../entities/work.entity';

/** 資料庫欄位 SMALLINT UNSIGNED 的上限（A4：不另設業務上限） */
export const MAX_ESTIMATED_DAYS = 65535;
const MAX_VERSION = 4294967295;

const LowerCase = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toLowerCase() : value,
  );

export class VersionDto {
  @IsInt()
  @Min(1)
  @Max(MAX_VERSION)
  version!: number;
}

export class CreateWorkDto {
  @LowerCase()
  @IsUUID()
  workTypeId!: string;

  @Trim()
  @IsText(200)
  title!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_ESTIMATED_DAYS)
  estimatedDurationDays!: number;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(Object.keys(OutputMode).length)
  @ArrayUnique()
  @IsEnum(OutputMode, { each: true })
  outputModes!: OutputMode[];

  /** 候選開始日；未提供視為 null */
  @IsOptional()
  @IsBusinessDate()
  startDate?: string | null;
}

/** 未提供的欄位代表不變；只有 startDate 可以設為 null */
export class UpdateWorkDto extends VersionDto {
  @IfProvided()
  @LowerCase()
  @IsUUID()
  workTypeId?: string;

  @IfProvided()
  @Trim()
  @IsText(200)
  title?: string;

  @IfProvided()
  @IsInt()
  @Min(1)
  @Max(MAX_ESTIMATED_DAYS)
  estimatedDurationDays?: number;

  @IfProvided()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(Object.keys(OutputMode).length)
  @ArrayUnique()
  @IsEnum(OutputMode, { each: true })
  outputModes?: OutputMode[];

  @IsOptional()
  @IsBusinessDate()
  startDate?: string | null;
}

export class UpdateWorkStatusDto extends VersionDto {
  @IsEnum(WorkStatus)
  status!: WorkStatus;
}

export class WorkListQueryDto extends PageQueryDto {
  @IfProvided()
  @IsEnum(WorkStatus)
  status?: WorkStatus;

  @IfProvided()
  @IsUUID()
  workTypeId?: string;
}

export interface WorkResponse {
  id: string;
  workTypeId: string;
  title: string;
  estimatedDurationDays: number;
  startDate: string | null;
  status: WorkStatus;
  completedAt: Date | null;
  outputModes: OutputMode[];
  version: number;
  /** 全部 ACTIVE 日期數，包含過去的日期 */
  plannedDateCount: number;
  hasSchedule: boolean;
  /** 最早的 ACTIVE 日期；與使用者輸入的 startDate 無關 */
  firstPlannedDate: string | null;
  createdAt: Date;
  updatedAt: Date;
}
