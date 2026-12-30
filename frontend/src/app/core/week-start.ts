import { DOCUMENT, Injectable, inject, signal } from '@angular/core';
import { Account } from './account';

/** 一週的第一天，數字與 Date.getUTCDay() 相同 */
export type WeekStartDay = 0 | 1;

/**
 * 月曆一週從哪一天開始。只影響顯示，因此存在這個瀏覽器，不經過後端。
 * 依使用者代碼分開存：同一個瀏覽器換人登入時互不影響。
 */
@Injectable({ providedIn: 'root' })
export class WeekStart {
  private readonly window = inject(DOCUMENT).defaultView;
  private readonly key = `worklog.week-start.${inject(Account).code ?? ''}`;
  private readonly value = signal(this.read());
  readonly day = this.value.asReadonly();

  /** 回傳是否成功記住；瀏覽器禁止儲存時，只有這次開啟有效 */
  set(day: WeekStartDay): boolean {
    this.value.set(day);
    try {
      this.window!.localStorage.setItem(this.key, String(day));
      return true;
    } catch {
      return false;
    }
  }

  private read(): WeekStartDay {
    try {
      return this.window!.localStorage.getItem(this.key) === '0' ? 0 : 1;
    } catch {
      return 1;
    }
  }
}
