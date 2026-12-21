import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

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
}
