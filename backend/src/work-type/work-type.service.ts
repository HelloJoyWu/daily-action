import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { AppError, ValidationError } from '../common/app-error';
import { DB_ERRNO, DB_NOW, dbErrno } from '../common/db-error';
import type { Page, PageQueryDto } from '../common/pagination';
import { WorkType } from '../entities/work-type.entity';
import {
  CreateWorkTypeDto,
  toWorkTypeResponse,
  UpdateWorkTypeDto,
  WorkTypeResponse,
} from './work-type.dto';

export const workTypeNotFound = () =>
  new AppError(
    'WORK_TYPE_NOT_FOUND',
    '找不到這個工作類型',
    HttpStatus.NOT_FOUND,
  );

/**
 * 名稱重複與「使用中不可刪除」都以資料庫約束判斷，不先查詢再寫入，
 * 避免兩個請求同時通過檢查。
 */
function translateDbError(error: unknown): unknown {
  switch (dbErrno(error)) {
    case DB_ERRNO.DUPLICATE_ENTRY:
      return new AppError(
        'WORK_TYPE_NAME_CONFLICT',
        '已有相同名稱的工作類型（不分大小寫）',
        HttpStatus.CONFLICT,
      );
    case DB_ERRNO.ROW_IS_REFERENCED:
      return new AppError(
        'WORK_TYPE_IN_USE',
        '已有工作使用這個類型，無法刪除',
        HttpStatus.CONFLICT,
      );
    default:
      return error;
  }
}

@Injectable()
export class WorkTypeService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async list({
    page,
    pageSize,
  }: PageQueryDto): Promise<Page<WorkTypeResponse>> {
    // 總數與該頁內容讀取同一個快照
    const [items, total] = await this.dataSource.transaction(
      'REPEATABLE READ',
      (em) =>
        em.getRepository(WorkType).findAndCount({
          order: { name: 'ASC', id: 'ASC' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
    );
    return { items: items.map(toWorkTypeResponse), page, pageSize, total };
  }

  async create(dto: CreateWorkTypeDto): Promise<WorkTypeResponse> {
    const id = randomUUID();
    try {
      return await this.dataSource.transaction(async (em) => {
        const repo = em.getRepository(WorkType);
        await repo.insert({ id, name: dto.name, color: dto.color });
        return toWorkTypeResponse(await repo.findOneByOrFail({ id }));
      });
    } catch (e) {
      throw translateDbError(e);
    }
  }

  async update(id: string, dto: UpdateWorkTypeDto): Promise<WorkTypeResponse> {
    if (dto.name === undefined && dto.color === undefined) {
      throw new ValidationError({ body: ['name、color 至少提供一項'] });
    }
    try {
      return await this.dataSource.transaction(async (em) => {
        const repo = em.getRepository(WorkType);
        const current = await repo.findOne({
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!current) throw workTypeNotFound();
        await repo.update(id, {
          name: dto.name ?? current.name,
          color: dto.color ?? current.color,
          updatedAt: DB_NOW,
        });
        return toWorkTypeResponse(await repo.findOneByOrFail({ id }));
      });
    } catch (e) {
      throw translateDbError(e);
    }
  }

  async remove(id: string): Promise<void> {
    let affected: number | null | undefined;
    try {
      ({ affected } = await this.dataSource.getRepository(WorkType).delete(id));
    } catch (e) {
      throw translateDbError(e);
    }
    if (!affected) throw workTypeNotFound();
  }
}
