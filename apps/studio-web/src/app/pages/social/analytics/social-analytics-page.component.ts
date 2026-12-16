import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { catchError, forkJoin, of } from 'rxjs';
import { SocialChannelPickerComponent } from '../../../components/social/social-channel-picker.component';
import { SOCIAL_CHANNELS, socialChannelFromRoute } from '../../../components/social/social-channel';
import { SocialNavComponent } from '../../../components/social/social-nav.component';
import { AppEmptyStateComponent } from '../../../components/ui/app-empty-state.component';
import type { AnalyticsGroupBy, OptimizationMode, SocialAnalytics, SocialOptimization } from '../../../models/social-engine.models';
import { apiErrorMessage } from '../../../services/api-error';
import { AppContextService } from '../../../services/app-context.service';
import { ConfirmService } from '../../../services/confirm.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { StudioApiService } from '../../../services/studio-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { CHANNEL_LABELS, FORMAT_LABELS, INTENT_LABELS, METRIC_LABELS, OBJECTIVE_LABELS, labelOf } from '../../../components/social/social-labels';
import { barPercent, formatValue, GROUP_LABELS, metricColumns, metricLabel, PERIODS, statusTag } from './analytics-model';
import { OptimizationsPanelComponent } from './optimizations-panel.component';

const DAY_MS = 86_400_000;
const GROUP_KEYS = Object.keys(GROUP_LABELS) as AnalyticsGroupBy[];

type Reading = { recommendations: string[]; blockedReason: string | null };

@Component({
  selector: 'app-social-analytics-page',
  standalone: true,
  imports: [DatePipe, FormsModule, SocialNavComponent, SocialChannelPickerComponent, AppEmptyStateComponent, OptimizationsPanelComponent, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .an__filters { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; margin: 12px 0 16px; }
    .an__filters .au-select { min-width: 180px; padding-right: 36px; }
    .an__cell small { display: block; color: var(--au-muted); font-size: var(--au-fs-caption); }
    .an__bar { display: block; height: 6px; margin-top: 4px; min-width: 60px; background: var(--au-surface-2); border-radius: 3px; }
    .an__bar i { display: block; height: 100%; background: var(--au-brand); border-radius: 3px; }
    .an__block { margin-top: var(--au-s5, 24px); display: grid; gap: 8px; }
    .an__ai { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
  `],
  template: `
    <div class="au-page">
      <app-social-nav />
      <h2 class="visually-hidden">{{ 'Resultados' | t }}</h2>
      <p class="au-muted" style="margin-bottom: 12px">{{ 'Cómo han funcionado las publicaciones. Cada cifra dice si está medida, estimada, no disponible o si hay pocos datos; nunca se rellena con un cero.' | t }}</p>

      @if (!context.can('analytics.read')) {
        <app-empty-state icon="lock" title="No tienes permiso para ver los resultados" text="Pide a una persona administradora que te dé el permiso de analítica." />
      } @else if (!siteId()) {
        <app-empty-state title="Elige un sitio" text="Los resultados se miden por sitio." />
      } @else {
        <app-social-channel-picker [channel]="channel()" [all]="true" />
        <div class="an__filters">
          <div class="au-field">
            <label class="au-field__label" for="an-period">{{ 'Periodo' | t }}</label>
            <select id="an-period" class="au-select" [ngModel]="days()" (ngModelChange)="days.set(+$event)">
              @for (p of periods; track p.days) { <option [ngValue]="p.days">{{ p.label | t }}</option> }
            </select>
          </div>
          <div class="au-field">
            <label class="au-field__label" for="an-group">{{ 'Agrupar por' | t }}</label>
            <select id="an-group" class="au-select" [ngModel]="groupBy()" (ngModelChange)="groupBy.set($event)">
              @for (g of groupKeys; track g) { <option [value]="g">{{ groupLabels[g] | t }}</option> }
            </select>
          </div>
          @if (data()?.groups?.length) {
            <div class="au-field">
              <label class="au-field__label" for="an-bar">{{ 'Cifra que se dibuja en barras' | t }}</label>
              <select id="an-bar" class="au-select" [ngModel]="barMetric()" (ngModelChange)="barMetric.set($event)">
                @for (m of metricKeys; track m) { <option [value]="m">{{ metricName(m) | t }}</option> }
              </select>
            </div>
          }
        </div>

        @if (loading()) {
          <div class="au-skeleton" style="height: 160px" role="status" [attr.aria-label]="'Cargando…' | t"></div>
        } @else if (error()) {
          <p class="au-banner au-banner--error" role="alert">{{ error() }}</p>
          <button type="button" class="au-btn au-btn--secondary" (click)="load()">{{ 'Reintentar' | t }}</button>
        } @else if (!data()?.groups?.length) {
          <app-empty-state icon="activity" title="Aún no hay resultados en este periodo" text="Aparecerán cuando haya publicaciones publicadas y leídas de la red." />
        } @else {
          <div class="au-table-wrap au-table-wrap--scrollable">
            <table class="au-table au-table--compact au-table--keep-columns">
              <caption class="au-muted" style="text-align: left">{{ 'Resultados por grupo' | t }}</caption>
              <thead>
                <tr>
                  <th scope="col">{{ groupLabels[groupBy()] | t }}</th>
                  <th scope="col">{{ 'Publicaciones' | t }}</th>
                  <th scope="col">{{ 'Leídas' | t }}</th>
                  @for (m of columns(); track m) { <th scope="col">{{ metricName(m) | t }}</th> }
                </tr>
              </thead>
              <tbody>
                @for (g of data()!.groups; track g.key; let i = $index) {
                  <tr>
                    <th scope="row">{{ rowLabel(g) | t }}</th>
                    <td>{{ g.posts }}</td>
                    <td>{{ g.measured }}</td>
                    @for (m of columns(); track m) {
                      <td class="an__cell">
                        @if (value(m, g.metrics[m]); as v) { {{ v }} } @else { <span class="au-muted">{{ tag(g.metrics[m]) | t }}</span> }
                        @if (g.metrics[m]; as cell) {
                          @if (cell.value !== null && cell.status !== 'measured' && cell.status !== 'unavailable') { <small>{{ tag(cell) | t }}</small> }
                          @if (cell.samples) { <small>{{ '{n} publicaciones' | t: { n: cell.samples } }}</small> }
                        }
                        @if (m === barMetric() && percent(m, i) !== null) { <span class="an__bar" aria-hidden="true"><i [style.width.%]="percent(m, i)"></i></span> }
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="au-hint">{{ 'Una cifra con menos de {n} publicaciones se marca como datos insuficientes.' | t: { n: data()!.minSamples } }}</p>
        }

        <section class="an__block" aria-labelledby="an-read">
          <h3 id="an-read" class="au-panel__title">{{ 'Cuándo y cómo se leen las cifras' | t }}</h3>
          <p class="au-muted">
            @if (lastRead(); as at) { {{ 'Última lectura: {date}.' | t: { date: (at | date: 'dd/MM/yyyy HH:mm') } }} } @else { {{ 'Todavía no se ha leído ninguna cifra.' | t }} }
            @if (intervalHours(); as h) { {{ 'Se leen solas de la red cada {n} h, y solo las que la red permite.' | t: { n: h } }} }
          </p>
          @if (context.can('projects.manage')) {
            <div><button type="button" class="au-btn au-btn--secondary" [disabled]="syncing()" (click)="syncNow()">{{ 'Leer ahora' | t }}</button></div>
          }
        </section>

        @if (context.can('projects.manage')) {
          <section class="an__block" aria-labelledby="an-ai">
            <h3 id="an-ai" class="au-panel__title">{{ 'Lectura con IA' | t }}</h3>
            <p class="au-muted">{{ 'Una IA lee estas cifras y sugiere qué probar. Hace una llamada de pago que se descuenta del presupuesto. No cambia nada.' | t }}</p>
            <div><button type="button" class="au-btn au-btn--secondary" [disabled]="analyzing() || !data()?.groups?.length" (click)="analyze()">{{ 'Leer con IA' | t }}</button></div>
            @if (analyzing()) { <p class="au-muted" role="status">{{ 'Leyendo…' | t }}</p> }
            @if (reading(); as r) {
              @if (r.blockedReason) {
                <p class="au-banner au-banner--warning" role="status">{{ 'No se ha hecho la llamada: {reason}' | t: { reason: r.blockedReason } }}</p>
              } @else if (!r.recommendations.length) {
                <p class="au-muted">{{ 'La IA no ha encontrado nada que sugerir con estas cifras.' | t }}</p>
              } @else {
                <ul class="an__ai">@for (rec of r.recommendations; track rec) { <li>{{ rec }}</li> }</ul>
              }
            }
          </section>
        }

        @if (optimizationsError()) {
          <p class="au-banner au-banner--error an__block" role="alert">{{ optimizationsError() }}</p>
        } @else {
          <section class="an__block">
            <app-optimizations-panel [items]="optimizations()" [mode]="mode()" [canDecide]="context.can('projects.manage')" (decided)="loadOptimizations()" />
          </section>
        }
      }
    </div>
  `,
})
export class SocialAnalyticsPageComponent {
  readonly context = inject(AppContextService);
  private readonly engine = inject(SocialEngineApiService);
  private readonly studio = inject(StudioApiService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  readonly periods = PERIODS;
  readonly groupKeys = GROUP_KEYS;
  readonly groupLabels = GROUP_LABELS;
  /** The server names a group by its id; the ones with Spanish names are named here. */
  rowLabel(g: { key: string; label: string }): string {
    const names: Partial<Record<AnalyticsGroupBy, Readonly<Record<string, string>>>> = { channel: CHANNEL_LABELS, intent: INTENT_LABELS, format: FORMAT_LABELS, objective: OBJECTIVE_LABELS, pillar: {}, audience: {}, cta: {} };
    const map = names[this.groupBy()];
    return map && g.label === g.key ? labelOf(map, g.key) : g.label;
  }
  readonly metricKeys = Object.keys(METRIC_LABELS);
  readonly metricName = metricLabel;
  readonly tag = (cell: Parameters<typeof statusTag>[0]) => statusTag(cell) ?? '';
  readonly value = formatValue;

  readonly siteId = computed(() => this.context.activeSite()?.id ?? null);
  readonly channel = socialChannelFromRoute();
  readonly days = signal(30);
  readonly groupBy = signal<AnalyticsGroupBy>('channel');
  readonly barMetric = signal('engagement_rate');

  readonly loading = signal(false);
  readonly error = signal('');
  readonly data = signal<SocialAnalytics | null>(null);
  readonly columns = computed(() => metricColumns(this.data()?.groups ?? []));

  readonly lastRead = signal<string | null>(null);
  readonly intervalHours = signal<number | null>(null);
  readonly syncing = signal(false);
  readonly analyzing = signal(false);
  readonly reading = signal<Reading | null>(null);
  readonly optimizations = signal<SocialOptimization[]>([]);
  readonly optimizationsError = signal('');
  readonly mode = signal<OptimizationMode | null>(null);
  private request = 0;

  constructor() {
    effect(() => {
      this.siteId(); this.channel(); this.days(); this.groupBy();
      untracked(() => { if (this.context.can('analytics.read') && this.siteId()) { this.load(); this.reading.set(null); } });
    });
    effect(() => {
      this.siteId();
      untracked(() => { if (this.context.can('analytics.read') && this.siteId()) { this.loadOptimizations(); this.loadReads(); } });
    });
  }

  percent(metric: string, index: number): number | null { return barPercent(metric, this.data()?.groups ?? [], index); }

  private range() {
    const to = new Date();
    return { channel: this.channel() ?? undefined, from: new Date(to.getTime() - this.days() * DAY_MS).toISOString(), to: to.toISOString(), groupBy: this.groupBy() };
  }

  load(): void {
    const siteId = this.siteId();
    if (!siteId) return;
    const id = ++this.request;
    this.loading.set(true);
    this.error.set('');
    this.engine.getAnalytics(siteId, this.range()).subscribe({
      next: (data) => { if (id === this.request) { this.data.set(data); this.loading.set(false); } },
      error: (e) => { if (id === this.request) { this.error.set(apiErrorMessage(e, tr('No se pudieron cargar los resultados.'))); this.loading.set(false); } },
    });
  }

  loadOptimizations(): void {
    const siteId = this.siteId();
    if (!siteId) return;
    this.optimizationsError.set('');
    forkJoin([this.engine.listOptimizations(siteId), this.engine.getStrategy(siteId).pipe(catchError(() => of(null)))]).subscribe({
      next: ([list, strategy]) => { this.optimizations.set(list.items); this.mode.set(strategy?.effective.config.optimization.mode ?? null); },
      error: (e) => this.optimizationsError.set(apiErrorMessage(e, tr('No se pudieron cargar las propuestas.'))),
    });
  }

  /** When the figures were last read, from both networks; a network that cannot be read adds nothing. */
  loadReads(): void {
    const siteId = this.siteId();
    if (!siteId) return;
    forkJoin(SOCIAL_CHANNELS.map((channel) => this.studio.getSocialMetrics(siteId, channel).pipe(catchError(() => of(null))))).subscribe((reads) => {
      const synced = reads.flatMap((r) => (r?.syncedAt ? [r.syncedAt] : [])).sort();
      this.lastRead.set(synced.at(-1) ?? null);
      const interval = reads.find((r) => r)?.intervalMs;
      this.intervalHours.set(interval ? Math.max(1, Math.round(interval / 3_600_000)) : null);
    });
  }

  syncNow(): void {
    const siteId = this.siteId();
    if (!siteId) return;
    this.syncing.set(true);
    this.studio.syncSocialMetrics(siteId).subscribe({
      next: (r) => {
        this.syncing.set(false);
        this.toast.success(tr('Leídas: {synced}. Con error: {failed}. En espera: {waiting}.', { synced: r.synced, failed: r.failed, waiting: r.waiting }));
        this.load(); this.loadReads();
      },
      error: (e) => { this.syncing.set(false); this.toast.error(apiErrorMessage(e, tr('No se pudieron leer las cifras.'))); },
    });
  }

  async analyze(): Promise<void> {
    const siteId = this.siteId();
    if (!siteId) return;
    const ok = await this.confirm.confirm({ title: tr('Leer con IA'), message: tr('Se hará una llamada a la IA que se paga y se descuenta del presupuesto de este sitio. El coste exacto no se conoce de antemano.'), confirmLabel: tr('Hacer la llamada') });
    if (!ok) return;
    this.analyzing.set(true);
    this.reading.set(null);
    this.engine.analyzeAnalytics(siteId, this.range()).subscribe({
      next: (r) => { this.analyzing.set(false); this.reading.set(r.analysis as Reading); },
      error: (e) => { this.analyzing.set(false); this.toast.error(apiErrorMessage(e, tr('No se pudo hacer la lectura.'))); },
    });
  }
}
