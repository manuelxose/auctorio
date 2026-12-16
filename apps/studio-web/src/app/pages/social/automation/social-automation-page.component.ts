import { ChangeDetectionStrategy, Component, HostListener, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BlockerListComponent } from '../../../components/social/blocker-list.component';
import { ChannelModeBadgeComponent } from '../../../components/social/channel-mode-badge.component';
import { CHANNEL_LABELS, MODE_HINTS, MODE_LABELS } from '../../../components/social/social-labels';
import type { ChannelMode, ChannelModesPatch, PlatformCapabilities, PlatformOperation, SitePolicy, SocialChannel } from '../../../models/social-engine.models';
import { SocialNavComponent } from '../../../components/social/social-nav.component';
import { AppContextService } from '../../../services/app-context.service';
import { ConfirmService } from '../../../services/confirm.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { SocialEmergencyStopComponent } from './social-emergency-stop.component';
import { SocialMigrationComponent } from './social-migration.component';
import { MODE_OPTIONS, channelState, confirmAutopilot, httpMessage } from './social-automation-shared';

const OPERATION_LABELS: Record<PlatformOperation, string> = {
  connect: 'Conectar la cuenta', text: 'Texto', image: 'Imagen', carousel: 'Carrusel', thread: 'Hilo', story: 'Historia',
  schedule: 'Programar', edit: 'Editar después de publicar', delete: 'Borrar de la red', metrics: 'Métricas',
};
const SUPPORT_LABELS = { supported: 'Automático', manual: 'A mano', unsupported: 'No disponible' } as const;

@Component({
  selector: 'app-social-automation-page',
  standalone: true,
  imports: [RouterLink, SocialNavComponent, BlockerListComponent, ChannelModeBadgeComponent, SocialEmergencyStopComponent, SocialMigrationComponent, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="au-page">
      <app-social-nav />
      <h2 class="au-panel__title">{{ 'Automatización' | t }}</h2>
      @if (!siteId()) {
        <p class="au-empty-note">{{ 'Elige un sitio para ver su automatización.' | t }}</p>
      } @else if (error()) {
        <p class="au-banner au-banner--error" role="alert">{{ error() | t }} <button type="button" class="au-btn au-btn--ghost au-btn--sm" (click)="load()">{{ 'Reintentar' | t }}</button></p>
      } @else if (!policy()) {
        <p class="au-muted" role="status">{{ 'Cargando…' | t }}</p>
      } @else {
        @let p = policy()!;
        @if (p.reviewPending) {
          <app-social-migration [siteId]="siteId()!" [preview]="true" [canManage]="canManage()" (accepted)="adopt($event)" />
        }
        <section class="auto__sec" [attr.aria-label]="'Modo del sitio' | t">
          <h3 class="auto__h">{{ 'Modo del sitio' | t }}</h3>
          <p><app-channel-mode-badge [mode]="p.siteMode" /> {{ modeHints[p.siteMode] | t }}</p>
          <p>
            <a routerLink="/studio/automation">{{ 'Cambiarlo en Modo y ritmo' | t }}</a>
            · {{ (p.paused ? 'La automatización está en pausa.' : 'La automatización no está en pausa.') | t }}
            <a routerLink="/studio/automation">{{ (p.paused ? 'Reanudarla' : 'Pausarla') | t }}</a>
          </p>
        </section>

        <section class="auto__sec" [attr.aria-label]="'Cada red' | t">
          <h3 class="auto__h">{{ 'Cada red' | t }}</h3>
          @if (!canManage()) { <p class="au-muted">{{ 'Solo quien administra el espacio de trabajo puede cambiar los modos.' | t }}</p> }
          @for (c of p.channels; track c.channel) {
            <article class="auto__ch">
              <header class="auto__chhead">
                <h4 class="auto__chname">{{ labels[c.channel] | t }}</h4>
                <span class="au-muted">{{ c.account ? c.account.displayName : ('Sin cuenta conectada' | t) }}</span>
              </header>
              <div class="au-field">
                <label class="au-field__label" [for]="'mode-' + c.channel">{{ 'Modo' | t }}</label>
                <select class="au-select" [id]="'mode-' + c.channel" #sel [disabled]="!canManage()" (change)="pick(c.channel, sel.value)">
                  @for (mode of modes; track mode) {
                    <option [value]="mode" [selected]="draft()[c.channel] === mode">{{ modeLabels[mode] | t }}</option>
                  }
                </select>
                <p class="au-hint">{{ modeHints[draft()[c.channel]] | t }}</p>
              </div>
              <p><strong>{{ (c.configuredMode === 'inherit' ? 'Ahora: {mode}, por el sitio' : 'Ahora: {mode}, por esta red') | t: { mode: (modeLabels[c.effectiveMode] | t) } }}</strong> · {{ stateOf(c) | t }}</p>
              <dl class="au-kv">
                <dt>{{ 'Automático activado' | t }}</dt><dd>{{ (c.automationEnabled ? 'Sí' : 'No') | t }}</dd>
                <dt>{{ 'Puede escribir' | t }}</dt><dd>{{ (c.generationAuthorized ? 'Sí' : 'No') | t }}</dd>
                <dt>{{ 'Puede publicar' | t }}</dt><dd>{{ (c.publicationAuthorized ? 'Sí' : 'No') | t }}</dd>
                <dt>{{ 'Cuenta conectada y funcionando' | t }}</dt><dd>{{ (c.accountConnected && c.accountOperational ? 'Sí' : 'No') | t }}</dd>
                <dt>{{ 'Proceso de publicación sano' | t }}</dt><dd>{{ (c.workerHealthy ? 'Sí' : 'No') | t }}</dd>
              </dl>
              @if (c.blockers.length) { <app-blocker-list [blockers]="c.blockers" /> }
            </article>
          }
          @if (canManage()) {
            <div class="auto__save">
              <button type="button" class="au-btn au-btn--primary" [disabled]="!changes().length || saving()" (click)="save()">{{ 'Guardar cambios' | t }}</button>
              @if (changes().length) { <span class="au-muted" role="status">{{ 'Hay cambios sin guardar.' | t }}</span> }
            </div>
          }
        </section>

        <app-social-emergency-stop [siteId]="siteId()!" [stop]="p.emergencyStop" [canManage]="canManage()" (changed)="load()" />

        <details class="auto__sec">
          <summary>{{ 'Qué permite cada red' | t }}</summary>
          @if (capabilities().length) {
            <div class="au-table-wrap au-table-wrap--scrollable">
              <table class="au-table au-table--compact">
                <caption class="auto__cap">{{ 'Automático: lo hace Auctorio. A mano: lo preparamos y lo publicas tú.' | t }}</caption>
                <thead><tr>
                  <th scope="col">{{ 'Operación' | t }}</th>
                  @for (cap of capabilities(); track cap.platform) { <th scope="col">{{ capLabel(cap) | t }}</th> }
                </tr></thead>
                <tbody>
                  @for (op of operations; track op) {
                    <tr>
                      <th scope="row">{{ operationLabels[op] | t }}</th>
                      @for (cap of capabilities(); track cap.platform) { <td>{{ supportLabels[cap.operations[op]] | t }}</td> }
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <p class="au-muted">{{ 'No hay información de las redes por ahora.' | t }}</p>
          }
        </details>
      }
    </div>
  `,
  styles: [`
    .auto__sec { border-top: 1px solid var(--au-border); padding-top: var(--au-s3, 12px); margin-top: var(--au-s4, 16px); }
    .auto__h { margin: 0 0 6px; font-size: var(--au-fs-card); font-weight: 600; }
    .auto__ch { padding: var(--au-s3, 12px) 0; border-top: 1px solid var(--au-border); }
    .auto__chhead { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; }
    .auto__chname { margin: 0; font-size: var(--au-fs-body); font-weight: 600; }
    .auto__save { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-top: 8px; }
    .auto__cap { text-align: left; padding-bottom: 6px; color: var(--au-muted); }
    summary { cursor: pointer; font-weight: 600; }
  `],
})
export class SocialAutomationPageComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly context = inject(AppContextService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  readonly siteId = computed(() => this.context.activeSite()?.id ?? null);
  readonly canManage = computed(() => this.context.can('workspace.manage'));
  readonly policy = signal<SitePolicy | null>(null);
  readonly capabilities = signal<PlatformCapabilities[]>([]);
  readonly error = signal<string | null>(null);
  readonly saving = signal(false);
  /** Mode picked per channel, not yet saved. */
  readonly draft = signal<Record<string, ChannelMode>>({});
  readonly changes = computed(() => (this.policy()?.channels ?? []).filter((c) => this.draft()[c.channel] !== c.configuredMode));

  readonly labels = CHANNEL_LABELS;
  readonly modeLabels = MODE_LABELS;
  readonly modeHints = MODE_HINTS;
  readonly modes = MODE_OPTIONS;
  readonly operationLabels = OPERATION_LABELS;
  readonly operations = Object.keys(OPERATION_LABELS) as PlatformOperation[];
  readonly supportLabels = SUPPORT_LABELS;
  readonly stateOf = channelState;

  constructor() {
    effect(() => {
      if (this.siteId()) untracked(() => this.load());
    });
  }

  /** Closing the tab with unsaved modes asks first. */
  @HostListener('window:beforeunload', ['$event'])
  warnUnsaved(event: BeforeUnloadEvent): void {
    if (this.changes().length) event.preventDefault();
  }

  capLabel(cap: PlatformCapabilities): string {
    return CHANNEL_LABELS[cap.platform as SocialChannel] ?? cap.platform;
  }

  load(): void {
    const siteId = this.siteId();
    if (!siteId) return;
    this.error.set(null);
    this.api.getPolicy(siteId).subscribe({
      next: (policy) => this.adopt(policy),
      error: (error) => this.error.set(httpMessage(error)),
    });
    // The table is secondary: if it fails the page still works.
    this.api.getCapabilities(siteId).subscribe({ next: (result) => this.capabilities.set(result.items), error: () => this.capabilities.set([]) });
  }

  adopt(policy: SitePolicy): void {
    this.policy.set(policy);
    this.draft.set(Object.fromEntries(policy.channels.map((c) => [c.channel, c.configuredMode])));
  }

  pick(channel: SocialChannel, mode: string): void {
    this.draft.update((value) => ({ ...value, [channel]: mode as ChannelMode }));
  }

  async save(): Promise<void> {
    const siteId = this.siteId();
    const changed = this.changes();
    if (!siteId || !changed.length) return;
    const modes: ChannelModesPatch = Object.fromEntries(changed.map((c) => [c.channel, this.draft()[c.channel]]));
    if (Object.values(modes).includes('autopilot') && !(await confirmAutopilot(this.confirm))) return;
    this.saving.set(true);
    this.api.setPolicy(siteId, modes).subscribe({
      next: (policy) => {
        this.saving.set(false);
        this.adopt(policy);
        this.toast.success(tr('Modos guardados.'));
      },
      error: (error) => {
        this.saving.set(false);
        this.toast.error(tr(httpMessage(error)));
      },
    });
  }
}
