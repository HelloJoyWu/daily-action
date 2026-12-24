import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { DOCUMENT, Injectable, inject, signal } from '@angular/core';
import { tap } from 'rxjs';
import { API_BASE } from './api.service';
import { toApiError } from './api-error';

export type AccountProblem = 'CHANGED' | 'LOGIN_REQUIRED';

/**
 * 這個分頁屬於誰。代碼由登入關卡（deploy/gate）放在 cookie；自己電腦上沒有登入，沒有代碼。
 *
 * 只在開啟分頁時讀一次：同一個瀏覽器在別的分頁換人登入後，這裡仍是原本的人，
 * 才能發現不一致，不把這個分頁的內容存到別人那裡。
 */
@Injectable({ providedIn: 'root' })
export class Account {
  private readonly document = inject(DOCUMENT);
  readonly code = this.read();
  readonly problem = signal<AccountProblem | null>(null);

  /** 目前登入的人是否仍是這個分頁的人；不是就顯示提示 */
  check(): boolean {
    const now = this.read();
    if (now === this.code) return true;
    this.problem.set(now ? 'CHANGED' : 'LOGIN_REQUIRED');
    return false;
  }

  private read(): string | null {
    return /(?:^|;\s*)worklog_user=([a-z0-9]+)/.exec(this.document.cookie)?.[1] ?? null;
  }
}

/** 每個 API 請求都說明是替誰送的，由登入關卡核對；不符時整個分頁顯示提示 */
export const accountInterceptor: HttpInterceptorFn = (req, next) => {
  const account = inject(Account);
  if (!account.code || !req.url.startsWith(`${API_BASE}/`)) return next(req);
  return next(req.clone({ setHeaders: { 'X-Worklog-User': account.code } })).pipe(
    tap({
      error: (e: unknown) => {
        if (!(e instanceof HttpErrorResponse)) return;
        const { code } = toApiError(e);
        if (code === 'ACCOUNT_CHANGED') account.problem.set('CHANGED');
        if (code === 'LOGIN_REQUIRED') account.problem.set('LOGIN_REQUIRED');
      },
    }),
  );
};
