import { DOCUMENT, Injectable, computed, inject, signal } from '@angular/core';
import { Observable, map, tap } from 'rxjs';
import { Account } from './account';
import { toApiError } from './api-error';
import { ApiService, ProfileResponse } from './api.service';

const EMPTY: ProfileResponse = { displayName: null, avatar: null };

/**
 * 登入者自己設定的名稱與頭像，沒有設定就用代碼。
 * 上次的內容記在瀏覽器，開啟頁面時不會先閃過代碼；仍以後端為準。
 */
@Injectable({ providedIn: 'root' })
export class Profile {
  private readonly api = inject(ApiService);
  private readonly window = inject(DOCUMENT).defaultView;
  readonly code = inject(Account).code;
  private readonly key = `worklog.profile.${this.code}`;

  private readonly saved = signal(this.cached());
  /** 自己設定的名稱；沒有設定是空字串 */
  readonly customName = computed(() => this.saved().displayName ?? '');
  readonly name = computed(() => this.customName() || this.code || '');
  readonly avatar = computed(() => this.saved().avatar);
  /** 沒有選頭像時顯示的字；emoji 不會被切成一半 */
  readonly initial = computed(() => {
    const [first] = new Intl.Segmenter().segment(this.name());
    return first?.segment.toUpperCase() ?? '';
  });
  /** 已從後端取得，可以修改。沒有登入，或後端沒有這個功能（Docker 版）時一直是 false */
  readonly editable = signal(false);
  readonly error = signal<string | null>(null);

  constructor() {
    if (this.code) this.load();
  }

  load(): void {
    this.error.set(null);
    this.api.profile().subscribe({
      next: (p) => {
        this.apply(p);
        this.editable.set(true);
      },
      error: (e: unknown) => {
        const { code, message } = toApiError(e);
        if (code !== 'NOT_FOUND') this.error.set(message);
      },
    });
  }

  /** 只送出要改的項目；null 代表清除 */
  update(change: Partial<ProfileResponse>): Observable<void> {
    return this.api.updateProfile(change).pipe(
      tap((p) => this.apply(p)),
      map(() => undefined),
    );
  }

  private apply({ displayName, avatar }: ProfileResponse): void {
    this.saved.set({ displayName, avatar });
    try {
      this.window!.localStorage.setItem(this.key, JSON.stringify(this.saved()));
    } catch {
      // 只是避免閃爍，記不住也沒關係
    }
  }

  private cached(): ProfileResponse {
    try {
      const text = this.code && this.window!.localStorage.getItem(this.key);
      return text ? { ...EMPTY, ...(JSON.parse(text) as Partial<ProfileResponse>) } : EMPTY;
    } catch {
      return EMPTY;
    }
  }
}
