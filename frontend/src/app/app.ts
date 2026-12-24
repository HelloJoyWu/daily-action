import { Component, computed, DOCUMENT, inject } from '@angular/core';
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
  /** 部署版由登入關卡（deploy/gate）設定；自己電腦上沒有登入，不顯示登出 */
  protected readonly user = /(?:^|;\s*)worklog_user=([a-z0-9]+)/.exec(inject(DOCUMENT).cookie)?.[1];
  protected readonly weekday = computed(() => weekdayLabel(this.today()));
}
