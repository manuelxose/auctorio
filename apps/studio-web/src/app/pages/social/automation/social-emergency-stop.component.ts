import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { EmergencyStopView } from '../../../models/social-engine.models';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { httpMessage } from './social-automation-shared';

/** Emergency stop of the site: state, optional reason and confirmation. Only who can manage the workspace gets the buttons. */
@Component({
  selector: 'app-social-emergency-stop',
  standalone: true,
  imports: [FormsModule, DatePipe, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stop" [attr.aria-label]="'Parada de emergencia' | t">
      <h3 class="stop__title">{{ 'Parada de emergencia' | t }}</h3>
      @if (stop().active) {
        <p class="au-banner au-banner--error" role="status">
          {{ (stop().scope === 'workspace' ? 'Parada activada en todo el espacio de trabajo: no se genera ni se publica nada, tampoco a mano.' : 'Parada activada en este sitio: no se genera ni se publica nada, tampoco a mano.') | t }}
        </p>
        <dl class="au-kv">
          @if (stop().at) { <dt>{{ 'Desde' | t }}</dt><dd>{{ stop().at | date: 'dd/MM/yyyy HH:mm' }}</dd> }
          @if (stop().reason) { <dt>{{ 'Motivo' | t }}</dt><dd>{{ stop().reason }}</dd> }
        </dl>
        <p class="au-muted">{{ 'Para quitarla, pulsa Levantar la parada. Cada red vuelve a funcionar según su modo.' | t }}</p>
      } @else {
        <p class="au-muted">{{ 'Detiene de golpe todo lo que se genera y se publica en este sitio, también a mano y en la web.' | t }}</p>
      }
      @if (canManage()) {
        @if (open()) {
          <div class="au-field">
            <label class="au-field__label" for="stop-reason">{{ 'Motivo (opcional)' | t }}</label>
            <input id="stop-reason" class="au-input" type="text" maxlength="300" [(ngModel)]="reason" />
          </div>
          @if (stop().active && stop().scope === 'workspace') {
            <p class="au-hint">{{ 'Esta parada afecta a todo el espacio de trabajo, no solo a este sitio.' | t }}</p>
          }
          <div class="stop__actions">
            <button type="button" class="au-btn" [class.au-btn--danger]="!stop().active" [class.au-btn--primary]="stop().active" [disabled]="busy()" (click)="confirm()">
              {{ (stop().active ? 'Levantar la parada' : 'Confirmar la parada') | t }}
            </button>
            <button type="button" class="au-btn au-btn--ghost" (click)="open.set(false)">{{ 'Cancelar' | t }}</button>
          </div>
        } @else {
          <button type="button" class="au-btn au-btn--secondary" [class.au-btn--danger-ghost]="!stop().active" (click)="open.set(true)">
            {{ (stop().active ? 'Levantar la parada' : 'Activar la parada de emergencia') | t }}
          </button>
        }
      }
    </section>
  `,
  styles: [`
    .stop { border-top: 1px solid var(--au-border); padding-top: var(--au-s4, 16px); margin-top: var(--au-s5, 24px); }
    .stop__title { margin: 0 0 var(--au-s3, 12px); font-size: var(--au-fs-card); font-weight: 600; }
    .stop > button { margin-top: 8px; }
    .stop__actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  `],
})
export class SocialEmergencyStopComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly toast = inject(ToastService);
  readonly siteId = input.required<string>();
  readonly stop = input.required<EmergencyStopView>();
  readonly canManage = input(false);
  /** Emitted after the stop changed, so the page reloads the policy. */
  readonly changed = output<void>();
  readonly open = signal(false);
  readonly busy = signal(false);
  reason = '';
  private readonly lifting = computed(() => this.stop().active);

  confirm(): void {
    const lifting = this.lifting();
    this.busy.set(true);
    // A stop of the whole workspace is only lifted without a site.
    const siteId = lifting && this.stop().scope === 'workspace' ? null : this.siteId();
    this.api.setEmergencyStop({ active: !lifting, siteId, reason: lifting ? null : this.reason.trim() || null }).subscribe({
      next: () => {
        this.busy.set(false);
        this.open.set(false);
        this.reason = '';
        this.toast.success(tr(lifting ? 'Parada levantada.' : 'Parada de emergencia activada.'));
        this.changed.emit();
      },
      error: (error) => {
        this.busy.set(false);
        this.toast.error(tr(httpMessage(error)));
      },
    });
  }
}
