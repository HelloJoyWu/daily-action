import { Transform } from 'class-transformer';
import { IsOptional, IsUUID, ValidateBy } from 'class-validator';
import type { Page } from '../common/pagination';
import { IfProvided, IsBusinessDate, IsText, Trim } from '../common/validation';
import { DailyRecord } from '../entities/daily-record.entity';
import { Work, WorkStatus } from '../entities/work.entity';
import { VersionDto } from '../work/work.dto';

export const MAX_DAY_HOURS = 24;
/** TEXT 為 65535 bytes；utf8mb4 每字最多 4 bytes */
const MAX_CONTENT_LENGTH = 16000;

/** 0.1～24、最多小數 1 位的數字；不自行四捨五入 */
const IsHours = () =>
  ValidateBy({
    name: 'isHours',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'number' &&
        value >= 0.1 &&
        value <= MAX_DAY_HOURS &&
        Math.round(value * 10) / 10 === value,
      defaultMessage: (args) =>
        `${args?.property} 必須是 0.1～${MAX_DAY_HOURS} 的數字，最多小數 1 位`,
    },
  });

const LowerCase = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toLowerCase() : value,
  );

export class DayQueryDto {
  @IsBusinessDate()
  date!: string;
}

export class CreateDailyRecordDto {
  /** 未提供或 null 代表未關聯工作 */
  @IsOptional()
  @LowerCase()
  @IsUUID()
  workId?: string | null;

  @IsBusinessDate()
  date!: string;

  @IsHours()
  durationHours!: number;

  @Trim()
  @IsText(MAX_CONTENT_LENGTH)
  content!: string;
}

export class UpdateDailyRecordDto extends VersionDto {
  /** 未提供代表不變，null 代表解除關聯 */
  @IsOptional()
  @LowerCase()
  @IsUUID()
  workId?: string | null;

  @IfProvided()
  @IsBusinessDate()
  date?: string;

  @IfProvided()
  @IsHours()
  durationHours?: number;

  @IfProvided()
  @Trim()
  @IsText(MAX_CONTENT_LENGTH)
  content?: string;
}

export interface DailyRecordResponse {
  id: string;
  workId: string | null;
  date: string;
  durationHours: number;
  content: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkSummary {
  id: string;
  title: string;
  status: WorkStatus;
  workTypeId: string;
}

export interface DayResponse {
  date: string;
  totalHours: number;
  remainingHours: number;
  items: (DailyRecordResponse & { work: WorkSummary | null })[];
  /** 當天有有效排程的工作，供畫面優先列出；不限制可填的工作 */
  plannedWorks: WorkSummary[];
}

export interface WorkRecordsResponse extends Page<DailyRecordResponse> {
  /** 該工作全部紀錄的總和，不限本頁 */
  totalHours: number;
}

export function toDailyRecordResponse(r: DailyRecord): DailyRecordResponse {
  return {
    id: r.id,
    workId: r.workId,
    date: r.date,
    durationHours: r.durationHours,
    content: r.content,
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function toWorkSummary(w: Work): WorkSummary {
  return {
    id: w.id,
    title: w.title,
    status: w.status,
    workTypeId: w.workTypeId,
  };
}
