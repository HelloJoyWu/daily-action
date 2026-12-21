import { Component, OnInit, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { forkJoin, switchMap } from 'rxjs';
import { ApiService, HealthResponse, YearCoverage } from './core/api.service';

/**
 * M0 系統狀態頁：確認前端 → 後端 → 資料庫串接，以及官方假日資料涵蓋年度。
 * 月曆與工作功能在 M1～M3 加入。
 */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnInit {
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
        error: () => this.error.set('無法連線到後端 API，請確認後端已啟動（npm run start:dev）。'),
      });
  }
}
