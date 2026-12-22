import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { EMPTY, Observable, expand, map, reduce } from 'rxjs';

/** 所有 API 都走同一個前綴；開發時由 proxy.conf.json 轉到 NestJS（127.0.0.1:3000） */
export const API_BASE = '/api/v1.1';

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

/** 後端允許的每頁上限 */
const MAX_PAGE_SIZE = 100;

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);

  health(): Observable<HealthResponse> {
    return this.http.get<HealthResponse>(`${API_BASE}/health`);
  }

  holidayCoverage(years: number[]): Observable<YearCoverage[]> {
    return this.http.get<YearCoverage[]>(`${API_BASE}/holiday-calendar/coverage`, {
      params: { years: years.join(',') },
    });
  }

  /** 全部工作類型；超過一頁時依序讀完 */
  workTypes(): Observable<WorkType[]> {
    const load = (page: number) =>
      this.http.get<Page<WorkType>>(`${API_BASE}/work-types`, {
        params: { page, pageSize: MAX_PAGE_SIZE },
      });
    return load(1).pipe(
      expand((p) => (p.page * p.pageSize < p.total ? load(p.page + 1) : EMPTY)),
      map((p) => p.items),
      reduce((all, items) => [...all, ...items], [] as WorkType[]),
    );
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
}
