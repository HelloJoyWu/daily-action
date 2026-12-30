import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Account } from './core/account';
import { UserMenu } from './shared/user-menu';

/** 所有頁面共用的外框：標題列與主選單 */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, UserMenu],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  // 切回這個分頁時就檢查，不必等到送出資料才發現換人了
  host: {
    '(window:focus)': 'account.check()',
    '(document:visibilitychange)': 'account.check()',
  },
})
export class App {
  protected readonly account = inject(Account);

  protected reload(): void {
    location.reload();
  }
}
