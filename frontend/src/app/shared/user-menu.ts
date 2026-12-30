import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { Profile } from '../core/profile';
import { Avatar } from './avatar';

/** 右上角的頭像與選單 */
@Component({
  selector: 'app-user-menu',
  imports: [Avatar, RouterLink, RouterLinkActive],
  templateUrl: './user-menu.html',
  styleUrl: './user-menu.scss',
  host: {
    '(document:click)': 'closeOutside($event)',
    '(focusout)': 'closeOnLeave($event)',
    '(keydown.escape)': 'escape()',
  },
})
export class UserMenu {
  protected readonly profile = inject(Profile);
  protected readonly open = signal(false);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly button = viewChild.required<ElementRef<HTMLButtonElement>>('toggle');

  protected closeOutside(event: Event): void {
    if (!this.host.nativeElement.contains(event.target as Node)) this.open.set(false);
  }

  /** 以鍵盤移到選單外時關閉；點在沒有焦點的地方由 closeOutside 處理 */
  protected closeOnLeave(event: FocusEvent): void {
    const to = event.relatedTarget as Node | null;
    if (to && !this.host.nativeElement.contains(to)) this.open.set(false);
  }

  protected escape(): void {
    if (!this.open()) return;
    this.open.set(false);
    this.button().nativeElement.focus();
  }
}
