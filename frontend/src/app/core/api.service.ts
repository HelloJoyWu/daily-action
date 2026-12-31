import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { EMPTY, Observable, expand, map, reduce } from 'rxjs';

/** 所有 API 都走同一個前綴；開發時由 proxy.conf.json 轉到 NestJS（127.0.0.1:3000） */
export const API_BASE = '/api/v1.1';

/** 自己設定的顯示資料；null 代表沒有設定 */
export interface ProfileResponse {
  displayName: string | null;
  /** 內建頭像的代號 */
  avatar: string | null;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  database: 'up' | 'down';
  pendingMigrations: boolean | null;
  taiwanToday: string;
  apiVersion: string;
}

export interface YearCoverage {
  year: number;
  available: boolean;
  versionId: string | null;
  sourceName: string | null;
  fetchedAt: string | null;
  checksumSha256: string | null;
}

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface WorkType {
  id: string;
  name: string;
  /** #RRGGBB */
  color: string;
  createdAt: string;
  updatedAt: string;
}

export type WorkTypeInput = Pick<WorkType, 'name' | 'color'>;

export type WorkStatus = 'IN_PROGRESS' | 'COMPLETED';
export type OutputMode = 'ADD' | 'UPDATE';

export const OUTPUT_MODE_LABEL: Record<OutputMode, string> = { ADD: '新增', UPDATE: '更新' };
export const WORK_STATUS_LABEL: Record<WorkStatus, string> = {
  IN_PROGRESS: '進行中',
  COMPLETED: '已完成',
};

export interface WorkInput {
  workTypeId: string;
  title: string;
  /** 原始預估天數；排程增減不會改變它 */
  estimatedDurationDays: number;
  outputModes: OutputMode[];
  /** 候選開始日：只是自動排程的起點，不是實際排程 */
  startDate: string | null;
}

export interface Work extends WorkInput {
  id: string;
  status: WorkStatus;
  completedAt: string | null;
  version: number;
  plannedDateCount: number;
  hasSchedule: boolean;
  firstPlannedDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PlannedDateSource = 'AUTO' | 'MANUAL';

export interface PlannedDate {
  id: string;
  date: string;
  state: 'ACTIVE' | 'CANCELLED';
  source: PlannedDateSource;
  cancelReason: 'WORK_COMPLETED' | 'USER_REMOVED' | null;
}

export interface YearHolidays {
  year: number;
  /** null 代表該年度沒有完整的官方假日資料 */
  versionId: string | null;
  holidays: { date: string; note: string }[];
}

export interface CalendarVersion {
  year: number;
  versionId: string | null;
}

export interface SchedulePreview {
  version: number;
  startDate: string;
  estimatedDurationDays: number;
  dates: string[];
  retainedDates: string[];
  cancelDates: { date: string; source: PlannedDateSource }[];
  calendarVersions: CalendarVersion[];
}

export interface ScheduleDateInput {
  date: string;
  holidayOverride?: boolean;
  unverifiedConfirmed?: boolean;
}

export interface SaveScheduleInput {
  version: number;
  mode: PlannedDateSource;
  dates: ScheduleDateInput[];
  calendarVersions: CalendarVersion[];
  startDate?: string;
  estimatedDurationDays?: number;
}

export interface DailyRecordInput {
  /** null 代表未關聯工作 */
  workId: string | null;
  date: string;
  /** 0.1～24，小數 1 位 */
  durationHours: number;
  content: string;
}

export interface DailyRecord extends DailyRecordInput {
  id: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type WorkSummary = Pick<Work, 'id' | 'title' | 'status' | 'workTypeId'>;

export interface DayView {
  date: string;
  totalHours: number;
  remainingHours: number;
  items: (DailyRecord & { work: WorkSummary | null })[];
  /** 當天有有效排程的工作 */
  plannedWorks: WorkSummary[];
}

export interface WorkRecords extends Page<DailyRecord> {
  /** 該工作全部紀錄的總和，不限本頁 */
  totalHours: number;
}

export interface CalendarDay {
  date: string;
  /** 當天有有效排程的工作；與 recordedWorks 互不推算 */
  plannedWorkIds: string[];
  totalHours: number;
  recordCount: number;
  /** 未關聯工作的時數，已包含在 totalHours */
  unlinkedHours: number;
  recordedWorks: { workId: string; hours: number }[];
}

export interface CalendarMonth {
  month: string;
  totalHours: number;
  unlinkedHours: number;
  works: (WorkSummary & { version: number })[];
  /** 只列有排程或有紀錄的日期 */
  days: CalendarDay[];
  typeHours: { workTypeId: string; hours: number }[];
}

export interface WorkFilter {
  page: number;
  pageSize: number;
  status?: WorkStatus;
  workTypeId?: string;
}

/** 後端允許的每頁上限 */
const MAX_PAGE_SIZE = 100;

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);

  profile(): Observable<ProfileResponse> {
    return this.http.get<ProfileResponse>(`${API_BASE}/profile`);
  }

  updateProfile(change: Partial<ProfileResponse>): Observable<ProfileResponse> {
    return this.http.patch<ProfileResponse>(`${API_BASE}/profile`, change);
  }

  /** 計算目前密碼的金鑰需要的參數 */
  passwordSalt(code: string): Observable<{ salt: string; iterations: number }> {
    return this.http.get<{ salt: string; iterations: number }>(`${API_BASE}/auth/salt`, {
      params: { code },
    });
  }

  changePassword(body: { currentKey: string; salt: string; key: string }): Observable<void> {
    return this.http.post<void>(`${API_BASE}/password`, body);
  }

  health(): Observable<HealthResponse> {
    return this.http.get<HealthResponse>(`${API_BASE}/health`);
  }

  holidayCoverage(years: number[]): Observable<YearCoverage[]> {
    return this.http.get<YearCoverage[]>(`${API_BASE}/holiday-calendar/coverage`, {
      params: { years: years.join(',') },
    });
  }

  holidays(year: number): Observable<YearHolidays> {
    return this.http.get<YearHolidays>(`${API_BASE}/holiday-calendar/holidays`, {
      params: { year },
    });
  }

  workTypes(): Observable<WorkType[]> {
    return this.all<WorkType>('/work-types');
  }

  createWorkType(input: WorkTypeInput): Observable<WorkType> {
    return this.http.post<WorkType>(`${API_BASE}/work-types`, input);
  }

  updateWorkType(id: string, input: WorkTypeInput): Observable<WorkType> {
    return this.http.patch<WorkType>(`${API_BASE}/work-types/${id}`, input);
  }

  deleteWorkType(id: string): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/work-types/${id}`);
  }

  works({ page, pageSize, status, workTypeId }: WorkFilter): Observable<Page<Work>> {
    return this.http.get<Page<Work>>(`${API_BASE}/works`, {
      params: { page, pageSize, ...(status && { status }), ...(workTypeId && { workTypeId }) },
    });
  }

  /** 進行中、完全沒有有效排程的工作 */
  unscheduledWorks(pageSize: number): Observable<Page<Work>> {
    return this.http.get<Page<Work>>(`${API_BASE}/works/unscheduled`, {
      params: { page: 1, pageSize },
    });
  }

  work(id: string): Observable<Work> {
    return this.http.get<Work>(`${API_BASE}/works/${id}`);
  }

  createWork(input: WorkInput): Observable<Work> {
    return this.http.post<Work>(`${API_BASE}/works`, input);
  }

  /** version 為載入時的版本；期間被別處修改會回 409 VERSION_CONFLICT */
  updateWork(id: string, version: number, input: WorkInput): Observable<Work> {
    return this.http.patch<Work>(`${API_BASE}/works/${id}`, { version, ...input });
  }

  deleteWork(id: string, version: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/works/${id}`, { body: { version } });
  }

  setWorkStatus(id: string, version: number, status: WorkStatus): Observable<Work> {
    return this.http.patch<Work>(`${API_BASE}/works/${id}/status`, { version, status });
  }

  plannedDates(id: string, state: PlannedDate['state']): Observable<PlannedDate[]> {
    return this.all<PlannedDate>(`/works/${id}/schedule`, { state });
  }

  /** 只計算，不寫入 */
  previewSchedule(
    id: string,
    input: Pick<SchedulePreview, 'version' | 'startDate' | 'estimatedDurationDays'>,
  ): Observable<SchedulePreview> {
    return this.http.post<SchedulePreview>(`${API_BASE}/works/${id}/schedule/preview`, input);
  }

  saveSchedule(id: string, input: SaveScheduleInput): Observable<unknown> {
    return this.http.put(`${API_BASE}/works/${id}/schedule`, input);
  }

  /** 全部未刪除的工作，供選單使用 */
  allWorks(): Observable<Work[]> {
    return this.all<Work>('/works');
  }

  day(date: string): Observable<DayView> {
    return this.http.get<DayView>(`${API_BASE}/daily-records`, { params: { date } });
  }

  calendar(month: string): Observable<CalendarMonth> {
    return this.http.get<CalendarMonth>(`${API_BASE}/calendar`, { params: { month } });
  }

  /** 該月紀錄的 CSV 下載網址。連結不能帶標頭，改用參數告訴登入關卡是替誰下載 */
  calendarExportUrl(month: string, account: string | null): string {
    const url = `${API_BASE}/calendar/export?month=${month}`;
    return account ? `${url}&worklogUser=${account}` : url;
  }

  workRecords(workId: string, page: number): Observable<WorkRecords> {
    return this.http.get<WorkRecords>(`${API_BASE}/works/${workId}/daily-records`, {
      params: { page, pageSize: 20 },
    });
  }

  createRecord(input: DailyRecordInput): Observable<DailyRecord> {
    return this.http.post<DailyRecord>(`${API_BASE}/daily-records`, input);
  }

  updateRecord(id: string, version: number, input: DailyRecordInput): Observable<DailyRecord> {
    return this.http.patch<DailyRecord>(`${API_BASE}/daily-records/${id}`, { version, ...input });
  }

  deleteRecord(id: string, version: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/daily-records/${id}`, { body: { version } });
  }

  /** 讀完所有分頁 */
  private all<T>(path: string, params: Record<string, string> = {}): Observable<T[]> {
    const load = (page: number) =>
      this.http.get<Page<T>>(API_BASE + path, {
        params: { ...params, page, pageSize: MAX_PAGE_SIZE },
      });
    return load(1).pipe(
      expand((p) => (p.page * p.pageSize < p.total ? load(p.page + 1) : EMPTY)),
      map((p) => p.items),
      reduce((all, items) => [...all, ...items], [] as T[]),
    );
  }
}
