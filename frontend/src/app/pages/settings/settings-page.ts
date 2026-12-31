import { Component, inject, signal } from '@angular/core';
import { toApiError } from '../../core/api-error';
import { AVATARS } from '../../core/avatars';
import { Profile } from '../../core/profile';
import { WeekStart, WeekStartDay } from '../../core/week-start';
import { Avatar } from '../../shared/avatar';
import { PasswordForm } from './password-form';

@Component({
  selector: 'app-settings-page',
  imports: [Avatar, PasswordForm],
  templateUrl: './settings-page.html',
  styleUrl: './settings-page.scss',
})
export class SettingsPage {
  protected readonly maxName = 20;
  protected readonly profile = inject(Profile);
  protected readonly saving = signal(false);
  /** 第一個是不用圖片 */
  protected readonly avatars = [{ id: null, label: '文字' }, ...AVATARS];
  protected readonly avatarMessage = signal('');
  protected readonly avatarError = signal('');
  protected readonly nameMessage = signal('');
  protected readonly nameError = signal('');
  protected readonly weekStart = inject(WeekStart);
  protected readonly options: { day: WeekStartDay; label: string }[] = [
    { day: 1, label: '星期一' },
    { day: 0, label: '星期日' },
  ];
  protected readonly message = signal('');

  protected rename(event: Event, input: HTMLInputElement): void {
    event.preventDefault();
    if (this.saving()) return;
    const name = input.value.trim();
    this.nameMessage.set('');
    this.nameError.set('');
    if ([...name].length > this.maxName) {
      this.nameError.set(`名稱最多 ${this.maxName} 個字。`);
      return;
    }
    this.saving.set(true);
    this.profile.update({ displayName: name || null }).subscribe({
      next: () => {
        this.saving.set(false);
        input.value = name;
        this.nameMessage.set(name ? '已儲存。' : '已清除，改為顯示使用者代碼。');
      },
      error: (e: unknown) => {
        this.saving.set(false);
        this.nameError.set(toApiError(e).message);
      },
    });
  }

  protected pickAvatar(id: string | null): void {
    if (this.saving() || id === this.profile.avatar()) return;
    this.avatarMessage.set('');
    this.avatarError.set('');
    this.saving.set(true);
    this.profile.update({ avatar: id }).subscribe({
      next: () => {
        this.saving.set(false);
        this.avatarMessage.set('已儲存。');
      },
      error: (e: unknown) => {
        this.saving.set(false);
        this.avatarError.set(toApiError(e).message);
      },
    });
  }

  protected choose(day: WeekStartDay, label: string): void {
    this.message.set(
      this.weekStart.set(day)
        ? `已儲存，月曆從${label}開始。`
        : '這個瀏覽器不允許儲存設定，重新整理後會恢復原樣。',
    );
  }
}
