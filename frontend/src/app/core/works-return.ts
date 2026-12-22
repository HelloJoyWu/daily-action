import { Injectable } from '@angular/core';

/** 記住最近一次的工作清單網址，從內容頁返回時保留篩選與頁數 */
@Injectable({ providedIn: 'root' })
export class WorksReturn {
  url = '/works';
}
