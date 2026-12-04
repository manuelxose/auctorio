import { CommonModule } from '@angular/common';
import { Component, inject } from '@angular/core';
import { AppIconComponent } from './app-icon.component';
import { ToastService, type ToastItem } from '../../services/toast.service';
import { TPipe } from '../../services/studio-i18n.service';

@Component({
  selector: 'app-toast-host',
  standalone: true,
  imports: [CommonModule, AppIconComponent, TPipe],
  template: `
    <div class="au-toasts" aria-live="polite" aria-atomic="false">
      @for (toast of toasts; track toast.id) {
        <div class="au-toast" [class]="'au-toast--' + toast.tone" role="status">
          <!-- Deferred so the icon map stays out of the initial bundle; toasts only show after an action. -->
          @defer (on immediate) { <app-icon [name]="iconFor(toast)"></app-icon> }
          <span class="au-toast__text">{{ toast.message | t }}</span>
          <button
            class="au-toast__dismiss"
            type="button"
            [attr.aria-label]="'Cerrar aviso: {text}' | t: { text: toast.message }"
            (click)="dismiss(toast.id)"
          >
            @defer (on immediate) { <app-icon name="close"></app-icon> }
          </button>
        </div>
      }
    </div>
  `,
})
export class AppToastHostComponent {
  private readonly toastService = inject(ToastService);

  get toasts(): ToastItem[] {
    return this.toastService.toasts();
  }

  iconFor(toast: ToastItem): string {
    switch (toast.tone) {
      case 'success':
        return 'circle-check';
      case 'error':
        return 'warning';
      default:
        return 'info';
    }
  }

  dismiss(id: number): void {
    this.toastService.dismiss(id);
  }
}
