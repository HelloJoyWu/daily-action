import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { ValidationError } from '../common/app-error';
import { DB_ERRNO, DB_NOW, dbErrno } from '../common/db-error';
import type { Page } from '../common/pagination';
import {
  OutputMode,
  WorkOutputMode,
} from '../entities/work-output-mode.entity';
import { Work } from '../entities/work.entity';
import { workTypeNotFound } from '../work-type/work-type.service';
import { getWorkResponse, lockWork, toWorkResponses } from './work-access';
import {
  CreateWorkDto,
  UpdateWorkDto,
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
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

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
