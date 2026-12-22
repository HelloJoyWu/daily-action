import { Component, ElementRef, afterNextRender, input, output, viewChild } from '@angular/core';

/** 用 @if 控制顯示；內容以 <p> 傳入。開啟時焦點在「不要執行」的按鈕，避免誤按 Enter */
@Component({
  selector: 'app-confirm-dialog',
  template: `
    <dialog #dialog aria-labelledby="dialog-title" (cancel)="dismiss($event)">
      <h2 id="dialog-title">{{ heading() }}</h2>
      <ng-content />
      <div class="actions">
        <button
          type="button"
          [class]="danger() ? 'btn btn-danger' : 'btn btn-primary'"
          [disabled]="busy()"
          (click)="confirmed.emit()"
        >
          {{ confirmLabel() }}
        </button>
        <button type="button" class="btn" autofocus (click)="dismiss()">
          {{ dismissLabel() }}
        </button>
      </div>
    </dialog>
  `,
  styles: `
    dialog {
      width: min(560px, calc(100vw - 32px));
      padding: 28px;
      border: 0;
      border-radius: 8px;
      color: var(--ink);
    }

    dialog::backdrop {
      background: rgb(23 35 29 / 0.5);
    }

    h2 {
      font-size: 22px;
      overflow-wrap: anywhere;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      margin-top: 24px;
    }
  `,
})
export class ConfirmDialog {
  readonly heading = input.required<string>();
  readonly confirmLabel = input.required<string>();
  readonly dismissLabel = input.required<string>();
  readonly danger = input(false);
  readonly busy = input(false);
  readonly confirmed = output<void>();
  readonly dismissed = output<void>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  constructor() {
    afterNextRender(() => this.dialog().nativeElement.showModal());
  }

  /** 先關閉再由父元件移除，瀏覽器才會把焦點還給開啟它的按鈕 */
  protected dismiss(event?: Event): void {
    event?.preventDefault();
    this.dialog().nativeElement.close();
    this.dismissed.emit();
  }
}
