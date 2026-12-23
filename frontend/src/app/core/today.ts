import { DOCUMENT, DestroyRef, Injectable, inject, signal } from '@angular/core';
import { taiwanToday } from './taiwan-date';

/** 台灣今日；頁面開到隔天時，切回視窗就會更新 */
@Injectable({ providedIn: 'root' })
export class Today {
  private readonly value = signal(taiwanToday());
  readonly date = this.value.asReadonly();

  constructor() {
    const window = inject(DOCUMENT).defaultView;
    const refresh = () => this.refresh();
    window?.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => window?.removeEventListener('focus', refresh));
  }

  refresh(): string {
    this.value.set(taiwanToday());
    return this.value();
  }
}
