import { Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Account } from './core/account';
import { weekdayLabel } from './core/taiwan-date';
import { Today } from './core/today';

/** 所有頁面共用的外框：標題列與主選單 */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  // 切回這個分頁時就檢查，不必等到送出資料才發現換人了
  host: {
    '(window:focus)': 'account.check()',
    '(document:visibilitychange)': 'account.check()',
  },
})
export class App {
  protected readonly today = inject(Today).date;
  protected readonly account = inject(Account);
  protected readonly weekday = computed(() => weekdayLabel(this.today()));

  protected reload(): void {
    location.reload();
  }
}
