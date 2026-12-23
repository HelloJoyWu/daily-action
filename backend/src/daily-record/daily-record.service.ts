import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  AppError,
  ValidationError,
  VersionConflictError,
} from '../common/app-error';
import { Clock } from '../common/clock';
import { DB_NOW } from '../common/db-error';
import type { PageQueryDto } from '../common/pagination';
import { taiwanToday } from '../common/taiwan-date';
import { DailyRecord } from '../entities/daily-record.entity';
import { PlannedDate, PlannedDateState } from '../entities/planned-date.entity';
import { Work } from '../entities/work.entity';
import { workNotFound } from '../work/work-access';
import {
  CreateDailyRecordDto,
  DailyRecordResponse,
  DayResponse,
  MAX_DAY_HOURS,
  toDailyRecordResponse,
  toWorkSummary,
  UpdateDailyRecordDto,
  WorkRecordsResponse,
} from './daily-record.dto';

const recordNotFound = () =>
  new AppError(
    'DAILY_RECORD_NOT_FOUND',
    '找不到這筆工作紀錄',
    HttpStatus.NOT_FOUND,
  );

/** 以 0.1 小時為單位的整數計算，避免浮點數累加誤差 */
export const toTenths = (hours: number | string) =>
  Math.round(Number(hours) * 10);

/**
 * 可見紀錄的條件，須搭配 LEFT JOIN 工作（w）：未關聯，或所屬工作未刪除。
 * TypeORM 會在 JOIN 條件排除已刪除的工作，只看 w 是否為空會把它的紀錄誤認成未關聯。
 */
export const VISIBLE_RECORD =
  '(r.workId IS NULL OR (w.id IS NOT NULL AND w.deletedAt IS NULL))';

@Injectable()
export class DailyRecordService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: Clock,
  ) {}

  getDay(date: string): Promise<DayResponse> {
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      const records = await em
        .getRepository(DailyRecord)
        .createQueryBuilder('r')
        .leftJoinAndSelect('r.work', 'w')
        .where('r.date = :date', { date })
        .andWhere(VISIBLE_RECORD)
        .orderBy('r.createdAt', 'ASC')
        .addOrderBy('r.id', 'ASC')
        .getMany();
      const plannedWorks = await em
        .getRepository(Work)
        .createQueryBuilder('w')
        .where(
          (qb) =>
            `EXISTS ${qb
              .subQuery()
              .select('1')
              .from(PlannedDate, 'p')
              .where('p.workId = w.id')
              .andWhere('p.date = :date')
              .andWhere('p.state = :active')
              .getQuery()}`,
          { date, active: PlannedDateState.ACTIVE },
        )
        .orderBy('w.createdAt', 'ASC')
        .addOrderBy('w.id', 'ASC')
        .getMany();
      const total = records.reduce((n, r) => n + toTenths(r.durationHours), 0);
      return {
        date,
        totalHours: total / 10,
        remainingHours: (toTenths(MAX_DAY_HOURS) - total) / 10,
        items: records.map((r) => ({
          ...toDailyRecordResponse(r),
          work: r.work ? toWorkSummary(r.work) : null,
        })),
        plannedWorks: plannedWorks.map(toWorkSummary),
      };
    });
  }

  listByWork(
    workId: string,
    { page, pageSize }: PageQueryDto,
  ): Promise<WorkRecordsResponse> {
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      if (!(await em.getRepository(Work).existsBy({ id: workId }))) {
        throw workNotFound();
      }
      const repo = em.getRepository(DailyRecord);
      const [items, total] = await repo.findAndCount({
        where: { workId },
        order: { date: 'DESC', createdAt: 'DESC', id: 'ASC' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      });
      const sum = await repo.sum('durationHours', { workId });
      return {
        items: items.map(toDailyRecordResponse),
        page,
        pageSize,
        total,
        totalHours: toTenths(sum ?? 0) / 10,
      };
    });
  }

  async create(dto: CreateDailyRecordDto): Promise<DailyRecordResponse> {
    const id = randomUUID();
    await this.ensureDay(dto.date);
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      const workId = dto.workId ?? null;
      const works = await this.lockWorks(em, [workId]);
      if (workId && !works.has(workId)) throw workNotFound();
      await this.lockDays(em, [dto.date]);
      this.assertNotFuture(dto.date);
      await this.assertWithinLimit(em, dto.date, dto.durationHours, id);
      const repo = em.getRepository(DailyRecord);
      await repo.insert({ id, ...dto, workId });
      return toDailyRecordResponse(await repo.findOneByOrFail({ id }));
    });
  }

  async update(
    id: string,
    { version, ...change }: UpdateDailyRecordDto,
  ): Promise<DailyRecordResponse> {
    if (Object.values(change).every((v) => v === undefined)) {
      throw new ValidationError({ body: ['至少提供一個要修改的欄位'] });
    }
    if (change.date) await this.ensureDay(change.date);
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      const { record, works } = await this.lockRecord(
        em,
        id,
        version,
        change.workId,
      );
      const next = {
        workId: change.workId === undefined ? record.workId : change.workId,
        date: change.date ?? record.date,
        durationHours: change.durationHours ?? record.durationHours,
        content: change.content ?? record.content,
      };
      if (next.workId && !works.has(next.workId)) throw workNotFound();
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
        (k) => next[k] !== record[k],
      );
      if (!changed.length) return toDailyRecordResponse(record);

      // 只有內容不影響總時數
      if (changed.some((k) => k !== 'content')) {
        await this.lockDays(em, [record.date, next.date]);
        if (changed.includes('date')) this.assertNotFuture(next.date);
        await this.assertWithinLimit(em, next.date, next.durationHours, id);
      }
      const repo = em.getRepository(DailyRecord);
      await repo.update(id, { ...next, updatedAt: DB_NOW });
      return toDailyRecordResponse(await repo.findOneByOrFail({ id }));
    });
  }

  /** 永久刪除。只會減少當日總時數，不需要鎖定日期 */
  async remove(id: string, version: number): Promise<void> {
    await this.dataSource.transaction('REPEATABLE READ', async (em) => {
      await this.lockRecord(em, id, version);
      await em.getRepository(DailyRecord).delete(id);
    });
  }

  // 鎖定順序固定為：紀錄 → 工作（依 id）→ 日期（依日期），避免互相死鎖。
  // 鎖齊之前不得有一般讀取，否則會固定舊快照，加總時看不到他人剛寫入的紀錄。

  /** 鎖定紀錄與相關工作；所屬工作已刪除時視為紀錄不存在 */
  private async lockRecord(
    em: EntityManager,
    id: string,
    version: number,
    targetWorkId?: string | null,
  ): Promise<{ record: DailyRecord; works: Set<string> }> {
    const record = await em.getRepository(DailyRecord).findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!record) throw recordNotFound();
    const works = await this.lockWorks(em, [
      record.workId,
      targetWorkId ?? null,
    ]);
    if (record.workId && !works.has(record.workId)) throw recordNotFound();
    if (record.version !== version) {
      throw new VersionConflictError('這筆紀錄', record.version);
    }
    return { record, works };
  }

  /** 共享鎖：阻擋工作在寫入期間被刪除。略過 null，回傳存在且未刪除的工作 id */
  private async lockWorks(
    em: EntityManager,
    ids: (string | null)[],
  ): Promise<Set<string>> {
    const found = new Set<string>();
    const linked = ids.filter((id) => id !== null);
    for (const id of [...new Set(linked)].sort()) {
      const work = await em.getRepository(Work).findOne({
        select: { id: true },
        where: { id },
        lock: { mode: 'pessimistic_read' },
      });
      if (work) found.add(id);
    }
    return found;
  }

  /**
   * 在主交易開始前以獨立交易建立日期列。
   * 若在主交易內建立，並行搬移日期時會因間隙鎖而死鎖。
   */
  private async ensureDay(date: string): Promise<void> {
    await this.dataSource.query(
      'INSERT IGNORE INTO work_day (date) VALUES (?)',
      [date],
    );
  }

  /** 同一天的寫入依序進行，加總與寫入之間不會有其他人插入 */
  private async lockDays(em: EntityManager, dates: string[]): Promise<void> {
    for (const date of [...new Set(dates)].sort()) {
      const rows = await em.query<object[]>(
        'SELECT date FROM work_day WHERE date = ? FOR UPDATE',
        [date],
      );
      if (!rows.length) {
        throw new Error(`work_day 缺少 ${date}，無法保證單日上限`);
      }
    }
  }

  private assertNotFuture(date: string): void {
    const today = taiwanToday(this.clock.now());
    if (date > today) {
      throw new AppError(
        'FUTURE_DATE_NOT_ALLOWED',
        '工作紀錄不能填未來的日期',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { today },
      );
    }
  }

  /** 該日可見紀錄（含未關聯，不含已刪除工作）的總時數（不含 excludeId）加上本筆不得超過 24 小時 */
  private async assertWithinLimit(
    em: EntityManager,
    date: string,
    hours: number,
    excludeId: string,
  ): Promise<void> {
    const [{ total }] = await em.query<{ total: string }[]>(
      `SELECT COALESCE(SUM(r.duration_hour), 0) AS total
       FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
       WHERE r.date = ? AND r.id <> ? AND w.deleted_at IS NULL`,
      [date, excludeId],
    );
    const recorded = toTenths(total);
    const remaining = toTenths(MAX_DAY_HOURS) - recorded;
    if (toTenths(hours) > remaining) {
      throw new AppError(
        'DAILY_HOURS_EXCEEDED',
        `${date} 已填 ${recorded / 10} 小時，最多還能填 ${remaining / 10} 小時`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        {
          date,
          recordedHours: recorded / 10,
          remainingHours: remaining / 10,
        },
      );
    }
  }
}
