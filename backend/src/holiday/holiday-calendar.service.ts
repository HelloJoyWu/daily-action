import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, In } from 'typeorm';
import { HolidayDataIncompleteError } from '../common/app-error';
import { yearsBetween } from '../common/taiwan-date';
import { HolidayCalendarDay } from '../entities/holiday-calendar-day.entity';
import { HolidayCalendarVersion } from '../entities/holiday-calendar-version.entity';
import { parseOfficialCalendarCsv } from './official-calendar-csv.parser';

export const DEFAULT_SOURCE_NAME =
  '行政院人事行政總處 中華民國政府行政機關辦公日曆表（政府資料開放平臺 #14718）';

export interface ImportCalendarInput {
  content: Buffer;
  fileName: string;
  sourceName?: string;
  sourceUrl?: string | null;
  /** 官方檔案的取得時間；未提供時以匯入時間代替 */
  fetchedAt?: Date;
}

export interface ImportCalendarResult {
  versionId: string;
  year: number;
  created: boolean;
  isComplete: boolean;
  isActive: boolean;
  dayCount: number;
  missingDateCount: number;
  checksumSha256: string;
  /** 被此版本取代、改為非啟用的舊版本 */
  supersededVersionId: string | null;
}

export interface YearCoverage {
  year: number;
  available: boolean;
  versionId: string | null;
  sourceName: string | null;
  fetchedAt: Date | null;
  checksumSha256: string | null;
}

export interface LoadedCalendar {
  /** date -> 官方是否放假 */
  days: Map<string, boolean>;
  /** year -> 使用的假日資料版本 */
  versionByYear: Map<number, string>;
}

@Injectable()
export class HolidayCalendarService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * 匯入一份官方辦公日曆 CSV。
   * - 同年度同 checksum 重複匯入：不建立新版本（冪等）。
   * - 完整年度：建立新版本並啟用，舊版本改為非啟用但保留（不改寫已存排程）。
   * - 不完整年度：仍保存供追查，但不啟用；該年度視為缺資料。
   */
  async importCsv(input: ImportCalendarInput): Promise<ImportCalendarResult> {
    const parsed = parseOfficialCalendarCsv(input.content);
    const checksum = createHash('sha256').update(input.content).digest('hex');

    return this.dataSource.transaction(async (em) => {
      const versionRepo = em.getRepository(HolidayCalendarVersion);

      const existing = await versionRepo.findOne({
        where: { year: parsed.year, checksumSha256: checksum },
      });
      if (existing) {
        return {
          versionId: existing.id,
          year: existing.year,
          created: false,
          isComplete: existing.isComplete,
          isActive: existing.isActive,
          dayCount: existing.dayCount,
          missingDateCount: parsed.missingDateCount,
          checksumSha256: checksum,
          supersededVersionId: null,
        };
      }

      const now = new Date();
      const version = versionRepo.create({
        id: randomUUID(),
        year: parsed.year,
        sourceName: input.sourceName ?? DEFAULT_SOURCE_NAME,
        sourceUrl: input.sourceUrl ?? null,
        sourceFileName: input.fileName,
        fetchedAt: input.fetchedAt ?? now,
        checksumSha256: checksum,
        dayCount: parsed.dayCount,
        coverageStart: parsed.coverageStart,
        coverageEnd: parsed.coverageEnd,
        isComplete: parsed.isComplete,
        isActive: false,
        importedAt: now,
      });
      await versionRepo.insert(version);

      const dayRows = parsed.days.map((d) => ({
        versionId: version.id,
        date: d.date,
        isHoliday: d.isHoliday,
        note: d.note,
      }));
      for (let i = 0; i < dayRows.length; i += 200) {
        await em
          .getRepository(HolidayCalendarDay)
          .insert(dayRows.slice(i, i + 200));
      }

      let supersededVersionId: string | null = null;
      if (parsed.isComplete) {
        const current = await versionRepo.findOne({
          where: { year: parsed.year, isActive: true },
          lock: { mode: 'pessimistic_write' },
        });
        if (current) {
          await versionRepo.update(current.id, { isActive: false });
          supersededVersionId = current.id;
        }
        await versionRepo.update(version.id, { isActive: true });
      }

      return {
        versionId: version.id,
        year: parsed.year,
        created: true,
        isComplete: parsed.isComplete,
        isActive: parsed.isComplete,
        dayCount: parsed.dayCount,
        missingDateCount: parsed.missingDateCount,
        checksumSha256: checksum,
        supersededVersionId,
      };
    });
  }

  async getCoverage(years: number[]): Promise<YearCoverage[]> {
    const unique = [...new Set(years)].sort((a, b) => a - b);
    const active = unique.length
      ? await this.dataSource.getRepository(HolidayCalendarVersion).find({
          where: { year: In(unique), isActive: true, isComplete: true },
        })
      : [];
    return unique.map((year) => {
      const v = active.find((a) => a.year === year);
      return {
        year,
        available: !!v,
        versionId: v?.id ?? null,
        sourceName: v?.sourceName ?? null,
        fetchedAt: v?.fetchedAt ?? null,
        checksumSha256: v?.checksumSha256 ?? null,
      };
    });
  }

  async findMissingYears(start: string, end: string): Promise<number[]> {
    const coverage = await this.getCoverage(yearsBetween(start, end));
    return coverage.filter((c) => !c.available).map((c) => c.year);
  }

  /**
   * 載入區間內的官方日曆。任何一個必要年度缺少完整資料就整個拒絕（DEC-04b、PO-12），
   * 不會回傳部分資料讓呼叫端產生部分排程。
   */
  async loadCalendarOrThrow(
    start: string,
    end: string,
  ): Promise<LoadedCalendar> {
    const coverage = await this.getCoverage(yearsBetween(start, end));
    const missing = coverage.filter((c) => !c.available).map((c) => c.year);
    if (missing.length) throw new HolidayDataIncompleteError(missing);

    const versionByYear = new Map<number, string>(
      coverage.map((c) => [c.year, c.versionId as string]),
    );
    const rows = await this.dataSource
      .getRepository(HolidayCalendarDay)
      .createQueryBuilder('d')
      .select(['d.date', 'd.isHoliday'])
      .where('d.versionId IN (:...ids)', { ids: [...versionByYear.values()] })
      .andWhere('d.date BETWEEN :start AND :end', { start, end })
      .getMany();
    return {
      days: new Map(rows.map((r) => [r.date, !!r.isHoliday])),
      versionByYear,
    };
  }

  listVersions(): Promise<HolidayCalendarVersion[]> {
    return this.dataSource.getRepository(HolidayCalendarVersion).find({
      order: { year: 'ASC', importedAt: 'DESC' },
    });
  }
}
