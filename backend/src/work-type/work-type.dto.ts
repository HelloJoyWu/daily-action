import { Transform } from 'class-transformer';
import { Matches } from 'class-validator';
import { IfProvided, IsText, Trim } from '../common/validation';
import { WorkType } from '../entities/work-type.entity';

const IsColor = () =>
  Matches(/^#[0-9A-F]{6}$/, { message: 'color 必須是 #RRGGBB' });

const UpperCase = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  );

export class CreateWorkTypeDto {
  @Trim()
  @IsText(50)
  name!: string;

  @UpperCase()
  @IsColor()
  color!: string;
}

export class UpdateWorkTypeDto {
  @IfProvided()
  @Trim()
  @IsText(50)
  name?: string;

  @IfProvided()
  @UpperCase()
  @IsColor()
  color?: string;
}

export interface WorkTypeResponse {
  id: string;
  name: string;
  color: string;
  createdAt: Date;
  updatedAt: Date;
}

export function toWorkTypeResponse(t: WorkType): WorkTypeResponse {
  return {
    id: t.id,
    name: t.name,
    color: t.color,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}
