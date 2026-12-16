import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { BlockerListComponent } from '../../../components/social/blocker-list.component';
import { ChannelModeBadgeComponent } from '../../../components/social/channel-mode-badge.component';
import { CHANNEL_LABELS, MODE_HINTS, blockerFix, groupBlockers, type BlockerFix } from '../../../components/social/social-labels';
import { SocialNavComponent } from '../../../components/social/social-nav.component';
import type { EffectiveChannelPolicy, SocialBlocker, SocialOverview } from '../../../models/social-engine.models';
import { AppContextService } from '../../../services/app-context.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe } from '../../../services/studio-i18n.service';
import { SocialEmergencyStopComponent } from '../automation/social-emergency-stop.component';
import { SocialMigrationComponent } from '../automation/social-migration.component';
import { channelState, httpMessage, splitBlockers } from '../automation/social-automation-shared';

/** `reason` of an attention item is a raw code: this is what to tell the person instead. */
const ATTENTION_LABELS: Record<string, string> = {
  review_required: 'Necesita tu revisión.',
  draft_review: 'Está escrita y espera tu aprobación.',
  generation_failed: 'No se pudo escribir el texto.',
  release_blocked: 'Se detuvo antes de publicarse. Volverá al calendario cuando se resuelva la causa.',
  delivery_uncertain: 'No se sabe si la red la recibió. Compruébalo antes de reintentar.',
  x_post_delivery_uncertain: 'No se sabe si la red la recibió. Compruébalo antes de reintentar.',
  awaiting_retry: 'Falló y se reintentará.',
  stalled: 'Se quedó atascada.',
  failed: 'No se pudo publicar.',
  permanent: 'No se pudo publicar.',
  permanent_failure: 'No se pudo publicar.',
  retries_exhausted: 'No se pudo publicar tras varios intentos.',
  x_publish_failed: 'X no aceptó la publicación.',
};
const STATUS_LABELS: Record<string, string | undefined> = { ready: 'Lista', scheduled: 'Programada', queued: 'En cola', proposed: 'Propuesta', approved: 'Aprobada' };

export const attentionLabel = (reason: string): string => ATTENTION_LABELS[reason] ?? 'Necesita atención.';

@Component({
  selector: 'app-social-overview-page',
  standalone: true,
  imports: [RouterLink, DatePipe, DecimalPipe, SocialNavComponent, BlockerListComponent, ChannelModeBadgeComponent, SocialEmergencyStopComponent, SocialMigrationComponent, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="au-page">
      <app-social-nav />
      <h2 class="visually-hidden">{{ 'Resumen' | t }}</h2>
      @if (!siteId()) {
        <p class="au-empty-note">{{ 'Elige un sitio para ver el resumen de sus redes.' | t }}</p>
      } @else if (error()) {
        <p class="au-banner au-banner--error" role="alert">{{ error() | t }} <button type="button" class="au-btn au-btn--ghost au-btn--sm" (click)="load()">{{ 'Reintentar' | t }}</button></p>
      } @else if (!overview()) {
        <p class="au-muted" role="status">{{ 'Cargando…' | t }}</p>
      } @else {
        @let o = overview()!;
        @if (o.policy.reviewPending) { <app-social-migration [siteId]="siteId()!" /> }
        @if (o.policy.paused && !o.policy.emergencyStop.active) {
          <p class="au-banner au-banner--warning" role="status">
            {{ 'La automatización está en pausa. Puedes publicar a mano.' | t }} <a routerLink="/studio/automation">{{ 'Reanudarla' | t }}</a>
          </p>
        }

        @if (showSteps()) {
          <section class="ov__sec" [attr.aria-label]="'Primeros pasos' | t">
            <h3 class="ov__h">{{ 'Primeros pasos' | t }}</h3>
            <ol class="ov__steps">
              @for (step of steps(); track step.path) {
                <li>
                  <span [class]="'au-badge au-badge--' + (step.done ? 'success' : 'neutral')">{{ (step.done ? 'Hecho' : 'Pendiente') | t }}</span>
                  {{ step.label | t }}
                  <a [routerLink]="step.path">{{ step.action | t }}</a>
                </li>
              }
            </ol>
          </section>
        }

        <section class="ov__sec" [attr.aria-label]="'Tus redes' | t">
          <h3 class="ov__h">{{ 'Tus redes' | t }}</h3>
          @if (split().shared.length) { <div class="ov__shared"><app-blocker-list [blockers]="split().shared" /></div> }
          @for (c of o.policy.channels; track c.channel) {
            @let own = split().own(c);
            <article class="ov__ch">
              <header class="ov__chhead">
                <h4 class="ov__chname">{{ labels[c.channel] | t }}</h4>
                <app-channel-mode-badge [mode]="c.effectiveMode" [inherited]="c.source === 'global'" />
                <span class="au-muted">{{ c.account ? c.account.displayName : ('Sin cuenta conectada' | t) }}</span>
              </header>
              <p class="ov__state">{{ sentence(c) | t }}</p>
              <a class="au-btn au-btn--secondary au-btn--sm ov__next" [routerLink]="nextStep(own).path">{{ nextStep(own).label | t }}</a>
              @if (own.length > 1) {
                <details class="ov__more"><summary>{{ 'Ver todas las causas' | t }}</summary><app-blocker-list [blockers]="own" /></details>
              }
            </article>
          }
        </section>

        <section class="ov__sec" [attr.aria-label]="'Necesita tu atención' | t">
          <h3 class="ov__h">{{ 'Necesita tu atención' | t }}</h3>
          @if (o.attention.length || proposals() > 0) {
            @if (o.pendingPosts.drafts > 0) {
              <p>
                {{ (o.pendingPosts.drafts === 1 ? 'Hay una publicación escrita que espera tu aprobación.' : 'Hay {n} publicaciones escritas que esperan tu aprobación.') | t: { n: o.pendingPosts.drafts } }}
                <a routerLink="/studio/social" [queryParams]="{ tab: pendingTab(), view: 'drafts' }">{{ 'Verlas' | t }}</a>
              </p>
            }
            <ul class="ov__list">
              @for (item of o.attention; track item.id) {
                <li>
                  <strong>{{ item.title || ('Sin título' | t) }}</strong>
                  <span class="au-muted">{{ labels[item.channel] | t }}@if (item.reason !== 'draft_review') { · {{ reason(item.reason) | t }} }</span>
                  @if (item.kind === 'plan_item' && item.detail && item.detail !== item.title) { <span class="au-muted">{{ item.detail }}</span> }
                  <a [routerLink]="item.socialContentId ? '/studio/social' : '/studio/social/calendar'" [queryParams]="item.socialContentId ? { tab: item.channel, post: item.socialContentId } : null">{{ 'Abrir' | t }}</a>
                </li>
              }
              @if (proposals() > 0) {
                <li>{{ (proposals() === 1 ? 'Hay una propuesta de mejora por decidir.' : 'Hay propuestas de mejora por decidir.') | t }} <a routerLink="/studio/social/analytics">{{ 'Ver propuestas' | t }}</a></li>
              }
            </ul>
          } @else {
            <p class="au-muted">{{ 'Nada pendiente por ahora.' | t }}</p>
          }
        </section>

        <section class="ov__sec" [attr.aria-label]="'Próximas publicaciones' | t">
          <h3 class="ov__h">{{ 'Próximas publicaciones' | t }}</h3>
          @if (o.next.length) {
            <ul class="ov__list">
              @for (item of o.next; track item.id) {
                <li>
                  <strong>{{ labels[item.channel] | t }}</strong>
                  {{ item.scheduledFor ? (item.scheduledFor | date: 'dd/MM/yyyy HH:mm') : ('Sin fecha' | t) }}
                  {{ item.title || ('Sin título' | t) }}
                  <span class="au-badge au-badge--outline">{{ (statuses[item.status] ?? 'Pendiente') | t }}</span>
                </li>
              }
            </ul>
          } @else {
            <p class="au-muted">{{ 'No hay nada programado.' | t }} <a routerLink="/studio/social/calendar">{{ 'Ir al calendario' | t }}</a></p>
          }
        </section>

        <section class="ov__sec" [attr.aria-label]="'Gasto de IA' | t">
          <h3 class="ov__h">{{ 'Gasto de IA' | t }}</h3>
          <div class="au-table-wrap au-table-wrap--scrollable">
            <table class="au-table au-table--compact">
              <thead><tr><th scope="col">{{ 'Periodo' | t }}</th><th scope="col">{{ 'Gastado' | t }}</th><th scope="col">{{ 'Límite' | t }}</th></tr></thead>
              <tbody>
                <tr>
                  <th scope="row">{{ 'Hoy' | t }}</th><td>{{ o.spend.todayUsd | number: '1.2-4' }} USD</td>
                  <td>{{ o.spend.dailyLimitUsd === null ? ('Sin límite propio' | t) : (o.spend.dailyLimitUsd | number: '1.2-4') + ' USD' }}</td>
                </tr>
                <tr>
                  <th scope="row">{{ 'Este mes' | t }}</th><td>{{ o.spend.monthUsd | number: '1.2-4' }} USD</td>
                  <td>{{ o.spend.monthlyLimitUsd === null ? ('Sin límite propio' | t) : (o.spend.monthlyLimitUsd | number: '1.2-4') + ' USD' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p><a routerLink="/studio/social/strategy">{{ 'Cambiar los límites' | t }}</a></p>
        </section>

        <app-social-emergency-stop [siteId]="siteId()!" [stop]="o.policy.emergencyStop" [canManage]="canManage()" (changed)="load()" />
      }
    </div>
  `,
  styles: [`
    :host .au-banner { margin-bottom: var(--au-s4, 16px); }
    .ov__sec { border-top: 1px solid var(--au-border); padding-top: var(--au-s4, 16px); margin-top: var(--au-s5, 24px); }
    .ov__h { margin: 0 0 var(--au-s3, 12px); font-size: var(--au-fs-card); font-weight: 600; }
    .ov__shared { margin-bottom: var(--au-s3, 12px); }
    .ov__ch { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 16px; align-items: center; padding: 12px 0; border-top: 1px solid var(--au-border); }
    .ov__ch:first-of-type { border-top: 0; }
    .ov__chhead { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .ov__chname { margin: 0; font-size: var(--au-fs-body); font-weight: 600; }
    .ov__state { margin: 0; grid-column: 1; }
    .ov__next { grid-column: 2; grid-row: 1 / span 2; }
    .ov__more { grid-column: 1 / -1; }
    .ov__more summary { cursor: pointer; color: var(--au-muted); font-size: var(--au-fs-body-sm); }
    .ov__list, .ov__steps { margin: 0; padding-left: 18px; display: grid; gap: 8px; }
    .ov__list li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; }
    @media (max-width: 600px) { .ov__ch { grid-template-columns: minmax(0, 1fr); } .ov__next { grid-column: 1; grid-row: auto; justify-self: start; margin-top: 6px; } }
  `],
})
export class SocialOverviewPageComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly context = inject(AppContextService);

  readonly siteId = computed(() => this.context.activeSite()?.id ?? null);
  readonly canManage = computed(() => this.context.can('workspace.manage'));
  readonly overview = signal<SocialOverview | null>(null);
  readonly error = signal<string | null>(null);
  /** Whether the site stores a strategy of its own; null until known. */
  readonly hasStrategy = signal<boolean | null>(null);
  readonly proposals = signal(0);

  readonly labels = CHANNEL_LABELS;
  readonly statuses = STATUS_LABELS;
  /** Causes every network shares, shown once; each network keeps its own. */
  readonly split = computed(() => splitBlockers(this.overview()?.policy.channels ?? []));
  /** What the network does; when the only problem is shared (no account anywhere) say what its mode means instead of repeating it. */
  readonly sentence = (c: EffectiveChannelPolicy): string =>
    !c.accountConnected && this.split().shared.some((item) => item.code === 'account_missing') ? MODE_HINTS[c.effectiveMode] : channelState(c);
  /** The one next step of a network: the fix of its most serious own cause, or its mode. */
  readonly nextStep = (own: readonly SocialBlocker[]): BlockerFix => groupBlockers(own).flatMap((group) => group.items).map(blockerFix).find((fix) => fix) ?? { label: 'Cambiar el modo', path: '/studio/social/automation' };
  readonly reason = attentionLabel;
  /** The posts page tab of the first post waiting for approval. */
  readonly pendingTab = computed(() => this.overview()?.attention.find((item) => item.kind === 'post' && item.reason === 'draft_review')?.channel ?? 'instagram');

  readonly steps = computed(() => {
    const policy = this.overview()?.policy;
    if (!policy) return [];
    return [
      { label: 'Conectar una cuenta de X o Instagram', action: 'Conectar', path: '/studio/connections', done: policy.channels.some((c) => c.accountConnected) },
      { label: 'Elegir cuánto automatizar', action: 'Elegir', path: '/studio/social/automation', done: !policy.reviewPending && policy.channels.some((c) => c.configuredMode !== 'inherit') },
      { label: 'Revisar la estrategia', action: 'Revisar', path: '/studio/social/strategy', done: this.hasStrategy() === true },
    ];
  });
  /** A site with nothing planned yet gets the steps; one that already works does not. */
  readonly showSteps = computed(() => {
    const o = this.overview();
    return !!o && !o.next.length && !o.attention.length && this.steps().some((step) => !step.done);
  });

  constructor() {
    effect(() => {
      if (this.siteId()) untracked(() => this.load());
    });
  }

  load(): void {
    const siteId = this.siteId();
    if (!siteId) return;
    this.error.set(null);
    this.api.getOverview(siteId).subscribe({
      next: (overview) => this.overview.set(overview),
      error: (error) => this.error.set(httpMessage(error)),
    });
    // Secondary facts: a failure leaves the step pending and the count at zero.
    this.api.getStrategy(siteId).subscribe({ next: (view) => this.hasStrategy.set(view.level !== null), error: () => this.hasStrategy.set(false) });
    if (this.context.can('analytics.read')) {
      this.api.listOptimizations(siteId).subscribe({
        next: (result) => this.proposals.set(result.items.filter((item) => item.status === 'recommended' || item.status === 'pending').length),
        error: () => this.proposals.set(0),
      });
    }
  }
}
