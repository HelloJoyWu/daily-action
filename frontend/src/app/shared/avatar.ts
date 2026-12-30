import { Component, computed, input } from '@angular/core';
import { avatarUrl } from '../core/avatars';

/** 圓形頭像：圖片；沒有選就用文字；兩者都沒有時是人像圖示。名稱由外層說明 */
@Component({
  selector: 'app-avatar',
  template: `
    @if (url(); as src) {
      <img [src]="src" alt="" width="36" height="36" />
    } @else if (initial()) {
      {{ initial() }}
    } @else {
      <svg viewBox="0 0 20 20">
        <circle cx="10" cy="7" r="3.2" />
        <path d="M3.8 17c.6-3.4 3-5.2 6.2-5.2s5.6 1.8 6.2 5.2" />
      </svg>
    }
  `,
  styles: `
    :host {
      display: grid;
      place-items: center;
      flex: none;
      width: var(--size, 36px);
      height: var(--size, 36px);
      overflow: hidden;
      border-radius: 50%;
      background: var(--green);
      color: #ffffff;
      font-size: calc(var(--size, 36px) * 0.47);
      font-weight: 700;
      line-height: 1;
    }

    img {
      display: block;
      width: 100%;
      height: 100%;
    }

    svg {
      width: 20px;
      height: 20px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.5;
      stroke-linecap: round;
    }
  `,
  // 有圖片時不要底色，避免從圓形邊緣透出來
  host: { 'aria-hidden': 'true', '[style.background]': "url() ? 'none' : null" },
})
export class Avatar {
  readonly avatar = input<string | null>(null);
  readonly initial = input('');
  protected readonly url = computed(() => avatarUrl(this.avatar()));
}
