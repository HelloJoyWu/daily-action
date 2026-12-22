import { Component, OnInit, inject, signal } from '@angular/core';
import { forkJoin, switchMap } from 'rxjs';
import { ApiService, HealthResponse, YearCoverage } from '../../core/api.service';
import { toApiError } from '../../core/api-error';

/** 系統狀態：前端 → 後端 → 資料庫串接，以及官方假日資料涵蓋年度 */
@Component({
  selector: 'app-status-page',
  templateUrl: './status-page.html',
  styleUrl: './status-page.scss',
})
export class StatusPage implements OnInit {
  private readonly api = inject(ApiService);

  protected readonly health = signal<HealthResponse | null>(null);
  protected readonly coverage = signal<YearCoverage[]>([]);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    this.api
      .health()
      .pipe(
        switchMap((h) => {
          const year = Number(h.taiwanToday.slice(0, 4));
          return forkJoin({
            health: [h],
            coverage: this.api.holidayCoverage([year, year + 1]),
          });
        }),
      )
      .subscribe({
        next: ({ health, coverage }) => {
          this.health.set(health);
          this.coverage.set(coverage);
        },
        error: (e: unknown) => this.error.set(toApiError(e).message),
      });
  }
}
