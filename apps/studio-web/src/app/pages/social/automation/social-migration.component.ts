import { ChangeDetectionStrategy, Component, effect, inject, input, output, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ChannelMode, PolicyMigration, SitePolicy, SocialChannel } from '../../../models/social-engine.models';
import { CHANNEL_LABELS, MODE_HINTS, MODE_LABELS } from '../../../components/social/social-labels';
import { ConfirmService } from '../../../services/confirm.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { MODE_OPTIONS, confirmAutopilot, httpMessage } from './social-automation-shared';

const WORKFLOW_LABELS: Record<string, string | undefined> = { auto: 'Automático', approve: 'Aprobar antes', manual: 'Manual' };

/**
 * Notice that the site still has to review its automation, and with `preview` the before, proposed and effect of each
 * channel, adjustable, with the accept button.
 */
@Component({
  selector: 'app-social-migration',
  standalone: true,
  imports: [RouterLink, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="au-banner au-banner--warning mig__banner" role="status">
      <p class="mig__text">{{ 'Hasta que revises y aceptes cómo quedan tus redes, no se planifica ni se publica nada automáticamente. Lo que pidas tú a mano sigue funcionando.' | t }}</p>
      @if (!preview()) { <a class="au-btn au-btn--secondary au-btn--sm" routerLink="/studio/social/automation">{{ 'Revisar ahora' | t }}</a> }
    </div>
    @if (preview()) {
      @if (error()) {
        <p class="au-banner au-banner--error" role="alert">{{ error() | t }}</p>
      } @else if (!migration()) {
        <p class="au-muted" role="status">{{ 'Cargando…' | t }}</p>
      } @else {
        <div class="au-table-wrap au-table-wrap--scrollable">
          <table class="au-table au-table--compact">
            <caption class="mig__caption">{{ 'Qué cambia en cada red' | t }}</caption>
            <thead><tr>
              <th scope="col">{{ 'Red' | t }}</th><th scope="col">{{ 'Antes' | t }}</th><th scope="col">{{ 'Propuesta' | t }}</th><th scope="col">{{ 'Efecto' | t }}</th>
            </tr></thead>
            <tbody>
              @for (row of migration()!.channels; track row.channel) {
                <tr>
                  <th scope="row">{{ labels[row.channel] | t }}</th>
                  <td>{{ (workflows[row.before.workflow] ?? row.before.workflow) | t }}</td>
                  <td>
                    <select class="au-select" [attr.aria-label]="'Modo de {channel}' | t: { channel: labels[row.channel] }" #sel [disabled]="!canManage()" (change)="pick(row.channel, sel.value)">
                      @for (mode of modes; track mode) {
                        <option [value]="mode" [selected]="chosen()[row.channel] === mode">{{ modeLabels[mode] | t }}</option>
                      }
                    </select>
                  </td>
                  <td>{{ (chosen()[row.channel] === row.proposed ? row.effect : modeHints[chosen()[row.channel]]) | t }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (canManage()) {
          <button type="button" class="au-btn au-btn--primary au-mt-2" [disabled]="busy()" (click)="accept()">{{ 'Aceptar y activar' | t }}</button>
        } @else {
          <p class="au-muted">{{ 'Solo quien administra el espacio de trabajo puede aceptarlo.' | t }}</p>
        }
      }
    }
  `,
  styles: [`
    :host { display: block; margin-bottom: var(--au-s4, 16px); }
    .mig__banner { margin-bottom: var(--au-s3, 12px); }
    .mig__text { margin: 0 0 6px; }
    .mig__caption { text-align: left; font-weight: 600; padding: 14px 14px 8px; }
  `],
})
export class SocialMigrationComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  readonly siteId = input.required<string>();
  readonly preview = input(false);
  readonly canManage = input(false);
  readonly accepted = output<SitePolicy>();
  readonly migration = signal<PolicyMigration | null>(null);
  readonly chosen = signal<Record<string, ChannelMode>>({});
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly labels = CHANNEL_LABELS;
  readonly modeLabels = MODE_LABELS;
  readonly modeHints = MODE_HINTS;
  readonly workflows = WORKFLOW_LABELS;
  readonly modes = MODE_OPTIONS;

  constructor() {
    effect(() => {
      const siteId = this.siteId();
      if (!this.preview()) return;
      untracked(() => this.api.getPolicyMigration(siteId).subscribe({
        next: (migration) => {
          this.migration.set(migration);
          this.chosen.set(Object.fromEntries(migration.channels.map((row) => [row.channel, row.proposed])));
        },
        error: (error) => this.error.set(httpMessage(error)),
      }));
    });
  }

  pick(channel: SocialChannel, mode: string): void {
    this.chosen.update((value) => ({ ...value, [channel]: mode as ChannelMode }));
  }

  async accept(): Promise<void> {
    if (Object.values(this.chosen()).includes('autopilot') && !(await confirmAutopilot(this.confirm))) return;
    this.busy.set(true);
    this.api.acceptPolicyMigration(this.siteId(), this.chosen()).subscribe({
      next: (policy) => {
        this.busy.set(false);
        this.toast.success(tr('Listo. Tus redes ya funcionan con el nuevo modo.'));
        this.accepted.emit(policy);
      },
      error: (error) => {
        this.busy.set(false);
        this.toast.error(tr(httpMessage(error)));
      },
    });
  }
}
