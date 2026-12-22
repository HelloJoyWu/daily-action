import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { ValidationError } from '../common/app-error';
import { Clock } from '../common/clock';
import { DB_ERRNO, DB_NOW, dbErrno } from '../common/db-error';
import type { Page, PageQueryDto } from '../common/pagination';
import { taiwanToday } from '../common/taiwan-date';
import {
  PlannedDate,
  PlannedDateCancelReason,
  PlannedDateState,
} from '../entities/planned-date.entity';
import {
  OutputMode,
  WorkOutputMode,
} from '../entities/work-output-mode.entity';
import { Work, WorkStatus } from '../entities/work.entity';
import {
  cancelPlannedDates,
  findActivePlannedDates,
} from '../schedule/planned-dates';
import { workTypeNotFound } from '../work-type/work-type.service';
import { getWorkResponse, lockWork, toWorkResponses } from './work-access';
import {
  CreateWorkDto,
  UpdateWorkDto,
  UpdateWorkStatusDto,
  WorkListQueryDto,
  WorkResponse,
} from './work.dto';

/** 工作類型是否存在由外鍵判斷，避免檢查後、寫入前被刪除 */
function translateDbError(error: unknown): unknown {
  return dbErrno(error) === DB_ERRNO.REFERENCED_ROW_MISSING
    ? workTypeNotFound()
    : error;
}

function insertOutputModes(
  em: EntityManager,
  workId: string,
  modes: OutputMode[],
) {
  return em
    .getRepository(WorkOutputMode)
    .insert(modes.map((mode) => ({ workId, mode })));
}

@Injectable()
export class WorkService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: Clock,
  ) {}

  list(query: WorkListQueryDto): Promise<Page<WorkResponse>> {
    const { page, pageSize, status, workTypeId } = query;
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      const [works, total] = await em.getRepository(Work).findAndCount({
        where: { status, workTypeId },
        order: { createdAt: 'DESC', id: 'ASC' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      });
      return {
        items: await toWorkResponses(em, works),
        page,
        pageSize,
        total,
      };
    });
  }

  /** 進行中且沒有任何有效排程的工作；只有過去日期也算已排程（DEC-03c） */
  listUnscheduled({
    page,
    pageSize,
  }: PageQueryDto): Promise<Page<WorkResponse>> {
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      const [works, total] = await em
        .getRepository(Work)
        .createQueryBuilder('w')
        .where('w.status = :status', { status: WorkStatus.IN_PROGRESS })
        .andWhere(
          (qb) =>
            `NOT EXISTS ${qb
              .subQuery()
              .select('1')
              .from(PlannedDate, 'p')
              .where('p.workId = w.id')
              .andWhere('p.state = :active')
              .getQuery()}`,
          { active: PlannedDateState.ACTIVE },
        )
        .orderBy('w.createdAt', 'DESC')
        .addOrderBy('w.id', 'ASC')
        .skip((page - 1) * pageSize)
        .take(pageSize)
        .getManyAndCount();
      return {
        items: await toWorkResponses(em, works),
        page,
        pageSize,
        total,
      };
    });
  }

  get(id: string): Promise<WorkResponse> {
    return this.dataSource.transaction('REPEATABLE READ', (em) =>
      getWorkResponse(em, id),
    );
  }

  async create(dto: CreateWorkDto): Promise<WorkResponse> {
    const id = randomUUID();
    try {
      return await this.dataSource.transaction(async (em) => {
        await em.getRepository(Work).insert({
          id,
          workTypeId: dto.workTypeId,
          title: dto.title,
          estimatedDurationDays: dto.estimatedDurationDays,
          startDate: dto.startDate ?? null,
        });
        await insertOutputModes(em, id, dto.outputModes);
        return getWorkResponse(em, id);
      });
    } catch (e) {
      throw translateDbError(e);
    }
  }

  /** 只修改基本資料，已完成的工作也可以；不會新增、移動或取消任何排程 */
  async update(id: string, dto: UpdateWorkDto): Promise<WorkResponse> {
    const { version, outputModes, ...basic } = dto;
    if ([outputModes, ...Object.values(basic)].every((v) => v === undefined)) {
      throw new ValidationError({ body: ['至少提供一個要修改的欄位'] });
    }
    try {
      return await this.dataSource.transaction(async (em) => {
        const work = await lockWork(em, id, version);
        const next = {
          workTypeId: dto.workTypeId ?? work.workTypeId,
          title: dto.title ?? work.title,
          estimatedDurationDays:
            dto.estimatedDurationDays ?? work.estimatedDurationDays,
          startDate:
            dto.startDate === undefined ? work.startDate : dto.startDate,
        };
        const basicChanged = (Object.keys(next) as (keyof typeof next)[]).some(
          (k) => next[k] !== work[k],
        );
        const modesChanged =
          outputModes !== undefined &&
          (await this.replaceOutputModes(em, id, outputModes));
        if (basicChanged || modesChanged) {
          // 只改輸出性質時也要更新 Work，version 才會剛好加 1
          await em
            .getRepository(Work)
            .update(id, { ...next, updatedAt: DB_NOW });
        }
        return getWorkResponse(em, id);
      });
    } catch (e) {
      throw translateDbError(e);
    }
  }

  /**
   * 完成：取消台灣今日之後的有效排程，今天與過去保留（DEC-02）。
   * 重新開啟：只改狀態，不恢復已取消的日期（DEC-03d）。
   * 狀態相同時不做任何變更，即使日期已跨日也不會再次取消。
   */
  updateStatus(
    id: string,
    { version, status }: UpdateWorkStatusDto,
  ): Promise<WorkResponse> {
    return this.dataSource.transaction(async (em) => {
      const work = await lockWork(em, id, version);
      if (work.status !== status) {
        const completed = status === WorkStatus.COMPLETED;
        // 取得鎖之後才取時間，且只取一次，避免等待期間跨日
        const now = this.clock.now();
        if (completed) {
          const today = taiwanToday(now);
          const active = await findActivePlannedDates(em, id);
          await cancelPlannedDates(
            em,
            active.filter((p) => p.date > today),
            PlannedDateCancelReason.WORK_COMPLETED,
            now,
          );
        }
        await em.getRepository(Work).update(id, {
          status,
          completedAt: completed ? now : null,
          updatedAt: DB_NOW,
        });
      }
      return getWorkResponse(em, id);
    });
  }

  /** 軟刪除：排程與實際紀錄都不動 */
  async remove(id: string, version: number): Promise<void> {
    await this.dataSource.transaction(async (em) => {
      await lockWork(em, id, version);
      await em
        .getRepository(Work)
        .update(id, { deletedAt: DB_NOW, updatedAt: DB_NOW });
    });
  }

  private async replaceOutputModes(
    em: EntityManager,
    workId: string,
    modes: OutputMode[],
  ): Promise<boolean> {
    const repo = em.getRepository(WorkOutputMode);
    const current = (await repo.findBy({ workId })).map((m) => m.mode);
    if (
      current.length === modes.length &&
      modes.every((m) => current.includes(m))
    ) {
      return false;
    }
    await repo.delete({ workId });
    await insertOutputModes(em, workId, modes);
    return true;
  }
}
