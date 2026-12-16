import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import type { OptimizationMode, SocialOptimization } from '../../../models/social-engine.models';
import { CHANNEL_LABELS, FORMAT_LABELS, INTENT_LABELS, labelOf } from '../../../components/social/social-labels';
import { apiErrorMessage } from '../../../services/api-error';
import { ConfirmService } from '../../../services/confirm.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { asShare, DIMENSION_LABELS, isDecidable, metricLabel, OPTIMIZATION_MODE_HINTS, OPTIMIZATION_MODE_LABELS, OPTIMIZATION_STATUS_LABELS } from './analytics-model';

type Evidence = { metric?: string; channelMean?: number; options?: Array<{ id: string; samples: number }> };

/** What the optimizer proposes, on what evidence, and the mode that decides whether it applies by itself. */
@Component({
  selector: 'app-optimizations-panel',
  standalone: true,
  imports: [DatePipe, RouterLink, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: grid; gap: var(--au-s3, 12px); }
    .op { padding: 12px 0; border-top: 1px solid var(--au-border); display: grid; gap: 8px; }
    .op__head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
    .op__actions { display: flex; gap: 8px; }
    .op__why { margin: 0; padding-left: 18px; font-size: var(--au-fs-body-sm); }
  `],
  template: `
    <h3 class="au-panel__title">{{ 'Propuestas de mejora' | t }}</h3>
    <p class="au-muted">
      {{ 'Cuando hay publicaciones suficientes, Auctorio propone mover un poco el peso de las intenciones, los pilares o los formatos hacia lo que mejor funciona. Nunca cambia los objetivos, los permisos ni los límites.' | t }}
    </p>
    @if (mode(); as m) {
      <p>
        <strong>{{ 'Modo actual' | t }}:</strong> {{ modeLabels[m] | t }}. {{ modeHints[m] | t }}
        <a routerLink="/studio/social/strategy" fragment="optimization">{{ 'Cambiar el modo en la estrategia' | t }}</a>
      </p>
    }
    @if (items().length === 0) {
      <p class="au-muted">{{ 'Aún no hay propuestas. Aparecen cuando hay publicaciones medidas suficientes y la optimización está activada.' | t }}</p>
    }
    @for (item of rows(); track item.item.id) {
      <article class="op">
        <div class="op__head">
          <span>
            <strong>{{ dimensions[item.item.dimension] ?? item.item.dimension | t }}</strong>
            @if (item.item.channel) { · {{ channelLabels[item.item.channel] }} }
            · <span class="au-muted">{{ item.item.createdAt | date: 'dd/MM/yyyy' }}</span>
          </span>
          <span class="au-badge au-badge--{{ item.tone }}">{{ item.status | t }}</span>
        </div>
        <div class="au-table-wrap au-table-wrap--scrollable">
          <table class="au-table au-table--compact au-table--keep-columns">
            <caption class="au-muted" style="text-align: left">{{ 'Qué cambia: de cuánto a cuánto' | t }}</caption>
            <thead><tr><th scope="col">{{ 'Opción' | t }}</th><th scope="col">{{ 'Ahora' | t }}</th><th scope="col">{{ 'Propuesto' | t }}</th></tr></thead>
            <tbody>
              @for (c of item.changes; track c.id) { <tr><th scope="row">{{ c.label | t }}</th><td>{{ c.from }}</td><td>{{ c.to }}</td></tr> }
            </tbody>
          </table>
        </div>
        <details>
          <summary>{{ 'En qué datos se basa' | t }}</summary>
          <ul class="op__why">
            @if (item.metric) { <li>{{ 'Métrica: {metric}' | t: { metric: item.metric } }}</li> }
            @for (o of item.options; track o.id) { <li>{{ '{name}: {n} publicaciones' | t: { name: o.label, n: o.samples } }}</li> }
          </ul>
        </details>
        @if (canDecide() && decidable(item.item.status)) {
          <div class="op__actions">
            <button type="button" class="au-btn au-btn--primary au-btn--sm" [disabled]="busy()" (click)="decide(item.item, 'apply')">{{ 'Aplicar' | t }}</button>
            <button type="button" class="au-btn au-btn--secondary au-btn--sm" [disabled]="busy()" (click)="decide(item.item, 'reject')">{{ 'Rechazar' | t }}</button>
          </div>
        }
      </article>
    }
  `,
})
export class OptimizationsPanelComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  readonly items = input.required<readonly SocialOptimization[]>();
  readonly mode = input<OptimizationMode | null>(null);
  readonly canDecide = input(false);
  readonly decided = output<void>();

  readonly busy = signal(false);
  readonly modeLabels = OPTIMIZATION_MODE_LABELS;
  readonly modeHints = OPTIMIZATION_MODE_HINTS;
  readonly dimensions = DIMENSION_LABELS;
  readonly channelLabels = CHANNEL_LABELS;
  readonly decidable = isDecidable;

  readonly rows = computed(() => this.items().map((item) => {
    const evidence = item.evidence as Evidence;
    const name = (id: string) => labelOf(item.dimension === 'formats' ? FORMAT_LABELS : INTENT_LABELS, id);
    const fromTotal = item.changes.reduce((sum, c) => sum + c.from, 0);
    const toTotal = item.changes.reduce((sum, c) => sum + c.to, 0);
    return {
      item,
      status: OPTIMIZATION_STATUS_LABELS[item.status as keyof typeof OPTIMIZATION_STATUS_LABELS] ?? item.status,
      tone: item.status === 'applied' ? 'success' : item.status === 'pending' || item.status === 'recommended' ? 'info' : 'neutral',
      changes: item.changes.map((c) => ({ id: c.id, label: name(c.id), from: asShare(c.from, fromTotal), to: asShare(c.to, toTotal) })),
      metric: evidence.metric ? tr(metricLabel(evidence.metric)) : null,
      options: (evidence.options ?? []).map((o) => ({ id: o.id, label: tr(name(o.id)), samples: o.samples })),
    };
  }));

  async decide(item: SocialOptimization, decision: 'apply' | 'reject'): Promise<void> {
    if (decision === 'apply' && !(await this.confirm.confirm({
      title: tr('Aplicar la propuesta'),
      message: tr('Se guardará una versión nueva de la estrategia con estos pesos. Puedes volver a la anterior desde el historial de la estrategia.'),
      confirmLabel: tr('Aplicar'),
    }))) return;
    this.busy.set(true);
    this.api.decideOptimization(item.id, decision).subscribe({
      next: (r) => {
        this.busy.set(false);
        if (r.status === 'expired') this.toast.info(tr('La propuesta había caducado porque la estrategia cambió. No se aplicó.'));
        else this.toast.success(tr(decision === 'apply' ? 'Propuesta aplicada.' : 'Propuesta rechazada.'));
        this.decided.emit();
      },
      error: (e) => { this.busy.set(false); this.toast.error(apiErrorMessage(e, tr('No se pudo guardar la decisión.'))); },
    });
  }
}
