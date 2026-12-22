import { HttpStatus } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { AppError } from '../common/app-error';
import { PlannedDate, PlannedDateState } from '../entities/planned-date.entity';
import { WorkOutputMode } from '../entities/work-output-mode.entity';
import { Work, WorkStatus } from '../entities/work.entity';
import type { WorkResponse } from './work.dto';

export const workNotFound = () =>
  new AppError('WORK_NOT_FOUND', '找不到這項工作', HttpStatus.NOT_FOUND);

/**
 * 鎖定 Work 並檢查版本。所有會改動 Work 或其子資料的交易都必須先呼叫，
 * 而且必須是交易內第一個查詢；先做一般讀取會固定舊快照，讀到過期的子資料。
 */
export async function lockWork(
  em: EntityManager,
  id: string,
  version: number,
): Promise<Work> {
  const work = await em.getRepository(Work).findOne({
    where: { id },
    lock: { mode: 'pessimistic_write' },
  });
  return assertVersion(work, version);
}

/** 不存在（含已刪除）回 404，版本過期回 409 */
export function assertVersion(work: Work | null, version: number): Work {
  if (!work) throw workNotFound();
  if (work.version !== version) {
    throw new AppError(
      'VERSION_CONFLICT',
      '這項工作已被其他操作修改，請重新載入後再試',
      HttpStatus.CONFLICT,
      { currentVersion: work.version },
    );
  }
  return work;
}

/** 已完成的工作必須先重新開啟，才能預覽或修改排程（DEC-03d） */
export function assertSchedulable(work: Work): void {
  if (work.status === WorkStatus.COMPLETED) {
    throw new AppError(
      'WORK_COMPLETED',
      '工作已完成，請先重新開啟再調整排程',
      HttpStatus.CONFLICT,
    );
  }
}

/** 組合回應；呼叫端須在交易內執行，讓工作與排程統計來自同一個快照 */
export async function toWorkResponses(
  em: EntityManager,
  works: Work[],
): Promise<WorkResponse[]> {
  if (!works.length) return [];
  const ids = works.map((w) => w.id);
  const modes = await em.getRepository(WorkOutputMode).find({
    where: { workId: In(ids) },
    order: { mode: 'ASC' },
  });
  const schedules = await em
    .getRepository(PlannedDate)
    .createQueryBuilder('p')
    .select('p.workId', 'workId')
    .addSelect('COUNT(*)', 'count')
    .addSelect('MIN(p.date)', 'first')
    .where('p.workId IN (:...ids)', { ids })
    .andWhere('p.state = :state', { state: PlannedDateState.ACTIVE })
    .groupBy('p.workId')
    .getRawMany<{ workId: string; count: string; first: string }>();

  return works.map((w) => {
    const schedule = schedules.find((s) => s.workId === w.id);
    const plannedDateCount = Number(schedule?.count ?? 0);
    return {
      id: w.id,
      workTypeId: w.workTypeId,
      title: w.title,
      estimatedDurationDays: w.estimatedDurationDays,
      startDate: w.startDate,
      status: w.status,
      completedAt: w.completedAt,
      outputModes: modes.filter((m) => m.workId === w.id).map((m) => m.mode),
      version: w.version,
      plannedDateCount,
      hasSchedule: plannedDateCount > 0,
      firstPlannedDate: schedule?.first ?? null,
      createdAt: w.createdAt,
      updatedAt: w.updatedAt,
    };
  });
}

export async function getWorkResponse(
  em: EntityManager,
  id: string,
): Promise<WorkResponse> {
  const work = await em.getRepository(Work).findOneBy({ id });
  if (!work) throw workNotFound();
  const [response] = await toWorkResponses(em, [work]);
  return response;
}
