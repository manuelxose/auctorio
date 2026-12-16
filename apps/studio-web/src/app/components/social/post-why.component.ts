import { DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { SocialDecision, SocialDimensions } from '../../models/social-engine.models';
import { TPipe } from '../../services/studio-i18n.service';
import { DECISION_LABELS, FORMAT_LABELS, INTENT_LABELS, OBJECTIVE_LABELS, ORIGIN_LABELS, labelOf } from './social-labels';

/** The decision that wrote the post: the newest "generated" or "regenerated" one (the list comes newest first). */
export const writingDecision = (decisions: readonly SocialDecision[]): SocialDecision | null =>
  decisions.find((entry) => (entry.kind === 'generated' || entry.kind === 'regenerated') && entry.snapshot?.prompt) ?? null;

/** Why the post exists, in plain words, and how it was written. The detail stays inside <details>. */
@Component({
  selector: 'app-post-why',
  standalone: true,
  imports: [DatePipe, DecimalPipe, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (dimensions(); as d) {
      <dl class="au-kv why__kv">
        <dt>{{ 'Objetivo' | t }}</dt><dd>{{ label(objectives, d.objective) | t }}</dd>
        <dt>{{ 'Intención' | t }}</dt><dd>{{ label(intents, d.intent) | t }}</dd>
        @if (d.pillar) { <dt>{{ 'Pilar' | t }}</dt><dd>{{ label({}, d.pillar) }}</dd> }
        @if (d.audience) { <dt>{{ 'Público' | t }}</dt><dd>{{ label({}, d.audience) }}</dd> }
        @if (d.cta) { <dt>{{ 'Llamada a la acción' | t }}</dt><dd>{{ d.cta }}</dd> }
        <dt>{{ 'Formato' | t }}</dt><dd>{{ label(formats, d.format) | t }}</dd>
        <dt>{{ 'Origen' | t }}</dt><dd>{{ label(origins, d.origin) | t }}</dd>
      </dl>
    }
    @if (reasons().length) {
      <ul class="why__list">
        @for (reason of reasons(); track $index) { <li>{{ reason.detail | t }}</li> }
      </ul>
    }
    @if (failed()) {
      <p class="au-hint">{{ 'No se pudo cargar el historial.' | t }}</p>
    } @else if (!decisions().length && !dimensions()) {
      <p class="au-hint">{{ 'Aún no hay nada guardado sobre por qué se creó.' | t }}</p>
    }
    @if (decisions().length) {
      <details class="why__details">
        <summary>{{ 'Historial de decisiones' | t }}</summary>
        <ol class="why__history">
          @for (decision of decisions(); track $index) {
            <li>
              <strong>{{ labelOfDecision(decision.kind) | t }}</strong>
              <span class="au-muted">{{ decision.createdAt | date: 'd MMM yyyy, HH:mm' }}</span>
              <span>{{ decision.summary | t }}</span>
              @if (decision.snapshot?.reasons?.length || decision.snapshot?.evidence?.length) {
                <ul class="why__list">
                  @for (reason of decision.snapshot?.reasons ?? []; track $index) { <li>{{ reason.detail | t }}</li> }
                  @for (item of decision.snapshot?.evidence ?? []; track item.id) {
                    <li>{{ 'Fuente:' | t }} @if (item.url) { <a [href]="item.url" target="_blank" rel="noopener">{{ item.title }}</a> } @else { {{ item.title }} }</li>
                  }
                </ul>
              }
            </li>
          }
        </ol>
      </details>
    }
    <h4 class="why__sub">{{ 'Cómo se escribió' | t }}</h4>
    @if (written(); as w) {
      <dl class="au-kv why__kv">
        @if (w.snapshot?.prompt; as prompt) { <dt>{{ 'Plantilla' | t }}</dt><dd>{{ prompt.label | t }}</dd> }
        @if (w.snapshot?.model; as model) { <dt>{{ 'Modelo' | t }}</dt><dd>{{ model.model }} ({{ model.provider }})</dd> }
        <dt>{{ 'Coste' | t }}</dt>
        <dd>
          @if (w.snapshot?.cost; as cost) {
            @if (cost.actualUsd > 0) { {{ cost.actualUsd | number: '1.2-4' }} USD }
            @else if (cost.estimatedUsd > 0) { {{ cost.estimatedUsd | number: '1.2-4' }} USD ({{ 'estimado' | t }}) }
            @else { {{ 'Sin coste registrado' | t }} }
          } @else { {{ 'No disponible' | t }} }
        </dd>
        @if (w.snapshot?.quality; as quality) {
          <dt>{{ 'Calidad' | t }}</dt>
          <dd>{{ quality.score | number: '1.0-0' }} / 100 · {{ (quality.passed ? 'Pasó el control' : 'No pasó el control') | t }}</dd>
        }
      </dl>
      @if (w.snapshot?.quality?.checks?.length) {
        <details class="why__details">
          <summary>{{ 'Controles de calidad' | t }}</summary>
          <ul class="why__list">
            @for (check of w.snapshot?.quality?.checks ?? []; track check.id) {
              <li>{{ (check.passed ? 'Correcto' : 'Falla') | t }}: {{ check.detail | t }}</li>
            }
          </ul>
          @if (w.snapshot?.quality?.reviewedByAi) { <p class="au-hint">{{ 'Revisado también por IA.' | t }}</p> }
        </details>
      }
    } @else {
      <p class="au-hint">{{ 'No hay datos guardados de cómo se escribió.' | t }}</p>
    }
  `,
  styles: [`
    .why__kv { margin: 0 0 var(--au-s3, 12px); }
    .why__list { margin: 0 0 var(--au-s3, 12px); padding-left: 18px; display: grid; gap: 4px; font-size: var(--au-fs-body-sm); }
    .why__details { margin-bottom: var(--au-s3, 12px); font-size: var(--au-fs-body-sm); }
    .why__details summary { cursor: pointer; }
    .why__history { margin: 8px 0 0; padding-left: 18px; display: grid; gap: 8px; }
    .why__history li { display: grid; gap: 2px; }
    .why__sub { margin: var(--au-s3, 12px) 0 6px; font-size: var(--au-fs-body-sm); font-weight: 600; }
  `],
})
export class PostWhyComponent {
  readonly dimensions = input<SocialDimensions | null>(null);
  readonly decisions = input<readonly SocialDecision[]>([]);
  /** True when the history could not be read. */
  readonly failed = input(false);

  readonly objectives = OBJECTIVE_LABELS;
  readonly intents = INTENT_LABELS;
  readonly formats = FORMAT_LABELS as Record<string, string>;
  readonly origins = ORIGIN_LABELS;
  readonly written = computed(() => writingDecision(this.decisions()));
  /** Why it was planned: the reasons of the oldest decision, which is the one that created it. */
  readonly reasons = computed(() => this.decisions().filter((entry) => entry.snapshot?.reasons?.length).at(-1)?.snapshot?.reasons ?? []);

  label = labelOf;
  labelOfDecision = (kind: string): string => (DECISION_LABELS as Record<string, string>)[kind] ?? kind;
}
