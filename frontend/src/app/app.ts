import { Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { weekdayLabel } from './core/taiwan-date';
import { Today } from './core/today';

/** 所有頁面共用的外框：標題列與主選單 */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  protected readonly today = inject(Today).date;
  protected readonly weekday = computed(() => weekdayLabel(this.today()));
}
