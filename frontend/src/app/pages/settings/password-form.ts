import { Component, inject, input, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../core/api-error';
import { ApiService } from '../../core/api.service';
import {
  ITERATIONS,
  MAX_LENGTH,
  MIN_LENGTH,
  deriveKey,
  newSalt,
  passwordProblem,
} from '../../core/password-key';

/** 改密碼。密碼只在瀏覽器計算成金鑰，不會送出 */
@Component({
  selector: 'app-password-form',
  templateUrl: './password-form.html',
  styleUrl: './settings-page.scss',
})
export class PasswordForm {
  readonly code = input.required<string>();
  private readonly api = inject(ApiService);
  protected readonly min = MIN_LENGTH;
  protected readonly max = MAX_LENGTH;
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');

  protected async submit(
    event: Event,
    current: HTMLInputElement,
    next: HTMLInputElement,
    again: HTMLInputElement,
  ): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    this.message.set('');
    this.error.set(this.problem(current.value, next.value, again.value) ?? '');
    if (this.error()) return;
    this.busy.set(true);
    try {
      await this.change(current.value, next.value);
      for (const field of [current, next, again]) field.value = '';
      this.message.set('密碼已更換。其他裝置要用新密碼重新登入。');
    } catch (e) {
      this.error.set(toApiError(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  private problem(current: string, next: string, again: string): string | null {
    if (!current) return '請輸入目前的密碼。';
    const problem = passwordProblem(next);
    if (problem) return `新${problem}。`;
    if (next !== again) return '兩次輸入的新密碼不一樣。';
    if (next === current) return '新密碼和目前的一樣。';
    return null;
  }

  private async change(current: string, next: string): Promise<void> {
    const old = await firstValueFrom(this.api.passwordSalt(this.code()));
    const salt = newSalt();
    const [currentKey, key] = await Promise.all([
      deriveKey(current, old.salt, old.iterations),
      deriveKey(next, salt, ITERATIONS),
    ]);
    await firstValueFrom(this.api.changePassword({ currentKey, salt, key }));
  }
}
