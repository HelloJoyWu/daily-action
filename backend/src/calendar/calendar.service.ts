import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { toWorkSummary } from '../daily-record/daily-record.dto';
import { toTenths, VISIBLE_RECORD } from '../daily-record/daily-record.service';
import { DailyRecord } from '../entities/daily-record.entity';
import { PlannedDate, PlannedDateState } from '../entities/planned-date.entity';
import { Work } from '../entities/work.entity';
import { CalendarDay, CalendarResponse } from './calendar.dto';
import { toCsv } from './records-csv';

/** 該月第一天與最後一天 */
function monthRange(month: string): { from: string; to: string } {
  const [year, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${last}` };
}

const byCreated = (a: Work, b: Work) =>
  a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1);

function addTo(map: Map<string, number>, key: string, value: number): void {
  map.set(key, (map.get(key) ?? 0) + value);
}

@Injectable()
export class CalendarService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  getMonth(month: string): Promise<CalendarResponse> {
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      const planned = await em
        .getRepository(PlannedDate)
        .createQueryBuilder('p')
        .innerJoinAndSelect('p.work', 'w')
        .where('p.date BETWEEN :from AND :to', monthRange(month))
        .andWhere('p.state = :active', { active: PlannedDateState.ACTIVE })
        .andWhere('w.deletedAt IS NULL')
        .getMany();
      const records = await this.records(em, month)
        .select(['r.id', 'r.date', 'r.workId', 'r.durationHours', 'w'])
        .getMany();

      const works = new Map<string, Work>();
      for (const { work } of [...planned, ...records]) {
        if (work) works.set(work.id, work);
      }
      const ordered = [...works.values()].sort(byCreated);
      const plannedKeys = new Set(planned.map((p) => p.date + p.workId));
      // 時數一律以 0.1 小時為單位的整數累加
      const dayTotal = new Map<string, number>();
      const dayCount = new Map<string, number>();
      const dayUnlinked = new Map<string, number>();
      const dayWork = new Map<string, number>();
      const types = new Map<string, number>();
      let total = 0;
      let unlinked = 0;
      for (const { date, durationHours, work } of records) {
        const tenths = toTenths(durationHours);
        total += tenths;
        addTo(dayTotal, date, tenths);
        addTo(dayCount, date, 1);
        if (work) {
          addTo(dayWork, date + work.id, tenths);
          addTo(types, work.workTypeId, tenths);
        } else {
          unlinked += tenths;
          addTo(dayUnlinked, date, tenths);
        }
      }
      const dates = [
        ...new Set([...planned, ...records].map((x) => x.date)),
      ].sort();

      return {
        month,
        totalHours: total / 10,
        unlinkedHours: unlinked / 10,
        works: ordered.map((w) => ({
          ...toWorkSummary(w),
          version: w.version,
        })),
        days: dates.map((date): CalendarDay => {
          const recorded = ordered
            .map((w) => ({
              workId: w.id,
              tenths: dayWork.get(date + w.id) ?? 0,
            }))
            .filter((r) => r.tenths > 0);
          return {
            date,
            plannedWorkIds: ordered
              .filter((w) => plannedKeys.has(date + w.id))
              .map((w) => w.id),
            totalHours: (dayTotal.get(date) ?? 0) / 10,
            recordCount: dayCount.get(date) ?? 0,
            unlinkedHours: (dayUnlinked.get(date) ?? 0) / 10,
            recordedWorks: recorded.map(({ workId, tenths }) => ({
              workId,
              hours: tenths / 10,
            })),
          };
        }),
        typeHours: [...types]
          .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
          .map(([workTypeId, tenths]) => ({ workTypeId, hours: tenths / 10 })),
      };
    });
  }

  /** 當月紀錄，一筆一列 */
  async exportMonth(month: string): Promise<string> {
    const records = await this.records(this.dataSource.manager, month)
      .leftJoinAndSelect('w.workType', 't')
      .orderBy('r.date', 'ASC')
      .addOrderBy('r.createdAt', 'ASC')
      .addOrderBy('r.id', 'ASC')
      .getMany();
    return toCsv([
      ['日期', '工作', '工作類型', '時數', '工作內容'],
      ...records.map((r) => [
        r.date,
        r.work?.title ?? '未關聯工作',
        r.work?.workType?.name ?? '',
        Number(r.durationHours),
        r.content,
      ]),
    ]);
  }

  private records(em: EntityManager, month: string) {
    return em
      .getRepository(DailyRecord)
      .createQueryBuilder('r')
      .leftJoinAndSelect('r.work', 'w')
      .where('r.date BETWEEN :from AND :to', monthRange(month))
      .andWhere(VISIBLE_RECORD);
  }
}
