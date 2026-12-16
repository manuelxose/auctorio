import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { CHANNEL_LABELS, FORMAT_LABELS, INTENT_LABELS, OBJECTIVE_LABELS, ORIGIN_LABELS, labelOf } from '../../../components/social/social-labels';
import type { DistributionRow, PlannedPost, SocialChannel, SocialStrategyConfig, StrategyPreview } from '../../../models/social-engine.models';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';

const DIMENSION_LABELS: Record<string, string> = {
  objective: 'Objetivo', intent: 'Intención', audience: 'Público', pillar: 'Tema', funnel: 'Fase', format: 'Formato', origin: 'Origen',
};
const STATUS_LABELS: Record<DistributionRow['status'], string> = { on_target: 'En el objetivo', under: 'Por debajo', over: 'Por encima' };

/** What the saved strategy would plan for the next two weeks. Writes nothing and calls no AI. */
@Component({
  selector: 'app-strategy-preview',
  standalone: true,
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="au-muted">{{ 'Mira qué publicaría la estrategia guardada en las próximas dos semanas. No crea ni publica nada.' | t }}</p>
    @if (dirty()) { <div class="au-banner au-banner--info" role="status">{{ 'La vista previa usa la estrategia guardada. Guarda tus cambios para verlos aquí.' | t }}</div> }
    <button type="button" class="au-btn au-btn--primary" [disabled]="loading() || !siteId()" (click)="load()">{{ (loading() ? 'Calculando…' : 'Ver cómo quedaría') | t }}</button>

    @if (error()) { <div class="au-banner au-banner--error" role="alert">{{ 'No se pudo calcular la vista previa. Inténtalo de nuevo.' | t }}</div> }

    @if (data(); as result) {
      <h3 class="sp__h">{{ 'Próximos posts' | t }} <span class="au-muted">· {{ channelLabel() | t }}</span></h3>
      @if (!result.posts.length) {
        <p class="au-muted">{{ 'La estrategia no planificaría ningún post en estas dos semanas.' | t }}</p>
      }
      <ol class="sp__list">
        @for (post of result.posts; track post.slot) {
          <li class="sp__post">
            <p class="sp__when">{{ when(post.slot) }}</p>
            @if (post.empty || !post.dimensions) {
              <p>{{ 'No hay contenido adecuado para este hueco.' | t }}</p>
            } @else {
              <p class="sp__topic">{{ post.dimensions.topic }}</p>
              <p class="au-muted">{{ summary(post) }}</p>
            }
            @if (post.reasons.length) {
              <ul class="sp__reasons">
                @for (reason of post.reasons; track $index) { <li>{{ reason.detail | t }}</li> }
              </ul>
            }
          </li>
        }
      </ol>

      <h3 class="sp__h">{{ 'Objetivo frente a lo planificado' | t }}</h3>
      @for (table of tables(); track table.id) {
        <div class="au-table-wrap">
          <table class="au-table au-table--compact">
            <caption class="sp__cap">{{ table.title | t }}</caption>
            <thead><tr><th scope="col">{{ 'Opción' | t }}</th><th scope="col">{{ 'Objetivo' | t }}</th><th scope="col">{{ 'Planificado' | t }}</th><th scope="col">{{ 'Estado' | t }}</th></tr></thead>
            <tbody>
              @for (row of table.rows; track row.id) {
                <tr><td>{{ row.name | t }}</td><td>{{ pct(row.target) }}</td><td>{{ pct(row.actual) }}</td><td>{{ statusLabels[row.status] | t }}</td></tr>
              }
            </tbody>
          </table>
        </div>
      }
    }
  `,
  styles: [`
    .sp__h { margin: var(--au-s4, 20px) 0 var(--au-s2, 8px); font-size: var(--au-fs-body); font-weight: 600; }
    .sp__list { list-style: none; margin: 0; padding: 0; }
    .sp__post { padding: var(--au-s2, 8px) 0; border-bottom: 1px solid var(--au-border); }
    .sp__post p { margin: 0 0 2px; }
    .sp__when { font-size: var(--au-fs-caption); color: var(--au-muted); }
    .sp__topic { font-weight: 550; }
    .sp__reasons { margin: 4px 0 0; padding-left: 18px; font-size: var(--au-fs-body-sm); color: var(--au-muted); }
    .sp__cap { text-align: left; font-weight: 550; padding: 8px 0 4px; }
  `],
})
export class StrategyPreviewComponent {
  private readonly api = inject(SocialEngineApiService);
  readonly siteId = input<string | null>(null);
  readonly channel = input.required<SocialChannel>();
  /** Edits not saved yet: the preview does not include them. */
  readonly dirty = input(false);
  /** Gives the names of audiences, pillars and phases the strategy defined itself. */
  readonly config = input<SocialStrategyConfig | null>(null);

  readonly loading = signal(false);
  readonly error = signal(false);
  readonly data = signal<StrategyPreview | null>(null);
  readonly statusLabels = STATUS_LABELS;
  readonly channelLabel = computed(() => CHANNEL_LABELS[this.channel()]);

  constructor() {
    // Another network or site: the old result no longer applies.
    effect(() => { this.channel(); this.siteId(); this.data.set(null); this.error.set(false); });
  }

  load() {
    const siteId = this.siteId();
    if (!siteId) return;
    this.loading.set(true);
    this.error.set(false);
    this.api.previewStrategy(siteId, this.channel()).subscribe({
      next: (result) => { this.data.set(result); this.loading.set(false); },
      error: () => { this.error.set(true); this.loading.set(false); },
    });
  }

  when = (slot: string) => new Date(slot).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  pct = (value: number) => `${Math.round(value * 100)} %`;

  summary(post: PlannedPost): string {
    const d = post.dimensions!;
    return [labelOf(FORMAT_LABELS, d.format), labelOf(INTENT_LABELS, d.intent), this.nameOf('pillar', d.pillar), this.nameOf('audience', d.audience)].filter(Boolean).map((text) => tr(text)).join(' · ');
  }

  readonly tables = computed(() => {
    const distribution = this.data()?.distribution ?? {};
    return Object.keys(DIMENSION_LABELS)
      .filter((id) => distribution[id]?.length)
      .map((id) => ({ id, title: DIMENSION_LABELS[id], rows: distribution[id].map((row) => ({ ...row, name: this.nameOf(id, row.id) })) }));
  });

  private nameOf(dimension: string, id: string | null): string {
    if (!id) return '';
    const config = this.config();
    const custom: Array<{ id: string; label: string }> = !config ? [] : dimension === 'audience' ? config.audiences : dimension === 'pillar' ? config.pillars : dimension === 'funnel' ? config.funnel
      : dimension === 'objective' ? config.objectives.custom : dimension === 'intent' ? config.intents : [];
    const fixed = dimension === 'objective' ? OBJECTIVE_LABELS : dimension === 'intent' ? INTENT_LABELS : dimension === 'format' ? FORMAT_LABELS : dimension === 'origin' ? ORIGIN_LABELS : {};
    return custom.find((entry) => entry.id === id)?.label || (fixed as Record<string, string>)[id] || id;
  }
}
