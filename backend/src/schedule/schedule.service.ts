import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { AppError, ValidationError } from '../common/app-error';
import { DB_NOW } from '../common/db-error';
import type { Page } from '../common/pagination';
import { isWeekend, yearOf } from '../common/taiwan-date';
import {
  PlannedDate,
  PlannedDateCancelReason,
  PlannedDateSource,
  PlannedDateState,
} from '../entities/planned-date.entity';
import { Work } from '../entities/work.entity';
import { HolidayCalendarService } from '../holiday/holiday-calendar.service';
import { nonWorkdayReason } from '../holiday/workday-rules';
import {
  assertSchedulable,
  assertVersion,
  getWorkResponse,
  lockWork,
  workNotFound,
} from '../work/work-access';
import { computeAutoSchedule } from './auto-schedule';
import {
  PlannedDateResponse,
  SaveScheduleDto,
  SaveScheduleResponse,
  ScheduleDateDto,
  SchedulePreviewDto,
  SchedulePreviewResponse,
  ScheduleQueryDto,
  toPlannedDateResponse,
} from './schedule.dto';

const BATCH = 1000;

/** 交易內已鎖定的假日資料，以及「畫面看到的版本」與目前版本的比對 */
interface LockedCalendar {
  /** 該年度目前版本；缺資料為 null。畫面看到的版本不同時拋出 409 */
  versionOf(year: number): string | null;
  holidays: ReadonlySet<string>;
}

type NewDate = Pick<
  PlannedDate,
  | 'date'
  | 'source'
  | 'holidayOverride'
  | 'unverifiedConfirmed'
  | 'calendarVersionId'
>;

function* chunks<T>(items: T[]): Generator<T[]> {
  for (let i = 0; i < items.length; i += BATCH) yield items.slice(i, i + BATCH);
}

const unprocessable = (code: string, message: string, dates?: string[]) =>
  new AppError(
    code,
    message,
    HttpStatus.UNPROCESSABLE_ENTITY,
    dates && { dates },
  );

@Injectable()
export class ScheduleService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly holidayCalendar: HolidayCalendarService,
  ) {}

  list(
    workId: string,
    { state, page, pageSize }: ScheduleQueryDto,
  ): Promise<Page<PlannedDateResponse>> {
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      if (!(await em.getRepository(Work).existsBy({ id: workId }))) {
        throw workNotFound();
      }
      const [items, total] = await em.getRepository(PlannedDate).findAndCount({
        where: { workId, state: state === 'ALL' ? undefined : state },
        order: { date: 'ASC', id: 'ASC' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      });
      return { items: items.map(toPlannedDateResponse), page, pageSize, total };
    });
  }

  /** 只計算，不寫入任何資料 */
  preview(
    workId: string,
    { version, startDate, estimatedDurationDays }: SchedulePreviewDto,
  ): Promise<SchedulePreviewResponse> {
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      const work = assertVersion(
        await em.getRepository(Work).findOneBy({ id: workId }),
        version,
      );
      assertSchedulable(work);
      const { dates, calendarVersions } = await computeAutoSchedule(
        startDate,
        estimatedDurationDays,
        async (year) => {
          const versions = await this.holidayCalendar.findActiveVersions(
            em,
            [year],
            { lock: false },
          );
          const versionId = versions.get(year);
          if (!versionId) return null;
          const holidays = await this.holidayCalendar.loadHolidays(em, [
            versionId,
          ]);
          return { versionId, holidays };
        },
      );
      const active = await this.findActive(em, workId);
      const next = new Set(dates);
      return {
        workId,
        version,
        startDate,
        estimatedDurationDays,
        dates,
        retainedDates: active
          .filter((p) => p.date < startDate)
          .map((p) => p.date),
        cancelDates: active
          .filter((p) => p.date >= startDate && !next.has(p.date))
          .map(({ date, source }) => ({ date, source })),
        calendarVersions,
      };
    });
  }

  async save(
    workId: string,
    dto: SaveScheduleDto,
  ): Promise<SaveScheduleResponse> {
    const auto = this.parseMode(dto);
    // 缺資料年度也要能阻擋同時匯入，需要 REPEATABLE READ 的間隙鎖
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      const work = await lockWork(em, workId, dto.version);
      assertSchedulable(work);
      // 必須在任何一般讀取之前鎖齊所有年度：一般讀取會固定快照，
      // 之後若等到新匯入的版本，會讀不到它的假日內容
      const calendar = await this.lockCalendar(em, dto);
      const active = await this.findActive(em, workId);

      let target: Set<string>;
      let added: NewDate[];
      if (auto) {
        const dates = await this.verifyAuto(dto, auto, calendar);
        const existing = new Set(active.map((p) => p.date));
        target = new Set([
          ...active.map((p) => p.date).filter((d) => d < auto.startDate),
          ...dates,
        ]);
        added = dates
          .filter((d) => !existing.has(d))
          .map((date) => ({
            date,
            source: PlannedDateSource.AUTO,
            holidayOverride: false,
            unverifiedConfirmed: false,
            calendarVersionId: calendar.versionOf(yearOf(date)),
          }));
      } else {
        const existing = new Set(active.map((p) => p.date));
        target = new Set(dto.dates.map((d) => d.date));
        // 已存在的日期保留原列與當初的確認證據，請求中的旗標不採用
        added = this.verifyManual(
          dto.dates.filter((d) => !existing.has(d.date)),
          calendar,
        );
      }

      const removed = active.filter((p) => !target.has(p.date));
      if (removed.length || added.length) {
        await this.cancel(em, removed);
        await this.insert(em, workId, added);
        // 排程不在 work 表內，仍須更新 Work 讓 version 剛好加 1
        await em.getRepository(Work).update(workId, { updatedAt: DB_NOW });
      }
      return {
        work: await getWorkResponse(em, workId),
        activePlannedDates: (await this.findActive(em, workId)).map(
          toPlannedDateResponse,
        ),
      };
    });
  }

  /** 檢查 mode 與欄位的搭配；AUTO 回傳計算參數，MANUAL 回傳 null */
  private parseMode(
    dto: SaveScheduleDto,
  ): { startDate: string; days: number } | null {
    const { startDate, estimatedDurationDays: days } = dto;
    const fields: Record<string, string[]> = {};
    if (dto.mode === PlannedDateSource.MANUAL) {
      if (startDate !== undefined) fields.startDate = ['MANUAL 不可提供'];
      if (days !== undefined)
        fields.estimatedDurationDays = ['MANUAL 不可提供'];
      if (Object.keys(fields).length) throw new ValidationError(fields);
      return null;
    }
    if (dto.dates.some((d) => d.holidayOverride || d.unverifiedConfirmed)) {
      fields.dates = ['AUTO 不可帶有確認旗標'];
    }
    if (startDate === undefined) fields.startDate = ['AUTO 必須提供'];
    if (days === undefined) fields.estimatedDurationDays = ['AUTO 必須提供'];
    if (
      startDate === undefined ||
      days === undefined ||
      Object.keys(fields).length
    ) {
      throw new ValidationError(fields);
    }
    return { startDate, days };
  }

  private async lockCalendar(
    em: EntityManager,
    dto: SaveScheduleDto,
  ): Promise<LockedCalendar> {
    const seen = new Map(
      dto.calendarVersions.map((v) => [v.year, v.versionId]),
    );
    const years = [
      ...new Set([...seen.keys(), ...dto.dates.map((d) => yearOf(d.date))]),
    ].sort((a, b) => a - b);
    const current = await this.holidayCalendar.findActiveVersions(em, years, {
      lock: true,
    });
    const holidays = await this.holidayCalendar.loadHolidays(em, [
      ...current.values(),
    ]);
    return {
      holidays,
      versionOf: (year) => {
        const shown = seen.get(year);
        if (shown === undefined) {
          throw new ValidationError({
            calendarVersions: [`缺少 ${year} 年的假日資料版本`],
          });
        }
        const actual = current.get(year) ?? null;
        if (actual !== (shown?.toLowerCase() ?? null)) {
          throw new AppError(
            'CALENDAR_CHANGED',
            `${year} 年的官方假日資料已更新，請重新確認排程`,
            HttpStatus.CONFLICT,
            { years: [year] },
          );
        }
        return actual;
      },
    };
  }

  /** 重新計算並要求結果與使用者確認的日期完全相同 */
  private async verifyAuto(
    dto: SaveScheduleDto,
    { startDate, days }: { startDate: string; days: number },
    calendar: LockedCalendar,
  ): Promise<string[]> {
    const { dates } = await computeAutoSchedule(startDate, days, (year) => {
      const versionId = calendar.versionOf(year);
      return versionId === null
        ? null
        : { versionId, holidays: calendar.holidays };
    });
    const submitted = new Set(dto.dates.map((d) => d.date));
    if (
      submitted.size !== dates.length ||
      !dates.every((d) => submitted.has(d))
    ) {
      throw unprocessable(
        'SCHEDULE_PREVIEW_MISMATCH',
        '日期與自動排程結果不符，請重新預覽',
      );
    }
    return dates;
  }

  /** 檢查手動新增的日期是否都有必要、且沒有多餘的使用者確認 */
  private verifyManual(
    dates: ScheduleDateDto[],
    calendar: LockedCalendar,
  ): NewDate[] {
    const superfluous: string[] = [];
    const unverified: string[] = [];
    const nonWorkday: string[] = [];
    const added = [...dates]
      .sort((a, b) => (a.date < b.date ? -1 : 1))
      .map(({ date, holidayOverride, unverifiedConfirmed }) => {
        const calendarVersionId = calendar.versionOf(yearOf(date));
        const needsUnverified = calendarVersionId === null;
        // 缺資料時只能判斷週末
        const needsOverride = needsUnverified
          ? isWeekend(date)
          : nonWorkdayReason(date, calendar.holidays.has(date)) !== null;
        if (
          (holidayOverride && !needsOverride) ||
          (unverifiedConfirmed && !needsUnverified)
        ) {
          superfluous.push(date);
        }
        if (needsUnverified && !unverifiedConfirmed) unverified.push(date);
        if (needsOverride && !holidayOverride) nonWorkday.push(date);
        return {
          date,
          source: PlannedDateSource.MANUAL,
          holidayOverride,
          unverifiedConfirmed,
          calendarVersionId,
        };
      });
    if (superfluous.length) {
      throw new ValidationError({
        dates: [`確認旗標與實際狀況不符：${superfluous.join('、')}`],
      });
    }
    if (unverified.length) {
      throw unprocessable(
        'UNVERIFIED_CONFIRMATION_REQUIRED',
        '部分日期沒有官方假日資料可驗證，請確認後再儲存',
        unverified,
      );
    }
    if (nonWorkday.length) {
      throw unprocessable(
        'HOLIDAY_OVERRIDE_REQUIRED',
        '部分日期是週末或官方假日，請確認後再儲存',
        nonWorkday,
      );
    }
    return added;
  }

  private findActive(
    em: EntityManager,
    workId: string,
  ): Promise<PlannedDate[]> {
    return em.getRepository(PlannedDate).find({
      where: { workId, state: PlannedDateState.ACTIVE },
      order: { date: 'ASC' },
    });
  }

  private async cancel(em: EntityManager, rows: PlannedDate[]): Promise<void> {
    for (const batch of chunks(rows)) {
      await em.getRepository(PlannedDate).update(
        { id: In(batch.map((p) => p.id)) },
        {
          state: PlannedDateState.CANCELLED,
          cancelReason: PlannedDateCancelReason.USER_REMOVED,
          cancelledAt: DB_NOW,
          updatedAt: DB_NOW,
        },
      );
    }
  }

  private async insert(
    em: EntityManager,
    workId: string,
    rows: NewDate[],
  ): Promise<void> {
    for (const batch of chunks(rows)) {
      await em
        .createQueryBuilder()
        .insert()
        .into(PlannedDate)
        .values(batch.map((row) => ({ ...row, id: randomUUID(), workId })))
        .updateEntity(false)
        .execute();
    }
  }
}
