import { TPipe } from '../../services/studio-i18n.service';
import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AppContextService } from '../../services/app-context.service';
import { SeoIntelligenceApiService, SeoPerformance } from '../../services/seo-intelligence-api.service';
import { SEO_LOCALE, SEO_ACTIONS, SEO_OUTCOMES, seoError, urlPath } from '../seo-labels';
import { AppEmptyStateComponent } from '../ui/app-empty-state.component';
import { AppIconComponent } from '../ui/app-icon.component';

const WIDTH = 760;
const HEIGHT = 220;
const PAD = 44;
const ROWS = 10;

type Metric = 'clicks' | 'impressions' | 'ctr' | 'position';
type Figures = { clicks: number; impressions: number; position: number | null };
/** Search Console's own colours and order. */
const METRICS: Array<{ key: Metric; label: string; short: string; color: string }> = [
  { key: 'clicks', label: 'Clics totales', short: 'Clics', color: '#4285F4' },
  { key: 'impressions', label: 'Impresiones totales', short: 'Impr.', color: '#5E35B1' },
  { key: 'ctr', label: 'CTR medio', short: 'CTR', color: '#00897B' },
  { key: 'position', label: 'Posición media', short: 'Posición', color: '#E8710A' },
];
const RANGES = [{ days: 7, label: '7 días' }, { days: 28, label: '28 días' }, { days: 90, label: '3 meses' }, { days: 480, label: '16 meses' }] as const;
type Range = (typeof RANGES)[number]['days'];

/** One metric of a row; CTR and position come from the summed figures, as Search Console does. */
export function metricValue(metric: Metric, row: Figures): number | null {
  if (metric === 'ctr') return row.impressions ? row.clicks / row.impressions : null;
  if (metric === 'position') return row.position;
  return row[metric];
}

/** Site Intelligence → Rendimiento: observed results and what was done, without claiming one caused the other. */
@Component({
  selector: 'app-seo-performance',
  standalone: true,
  providers: SEO_LOCALE,
  imports: [TPipe, CommonModule, RouterLink, AppIconComponent, AppEmptyStateComponent],
  styles: [`
    :host { display: grid; gap: 14px; }
    :host > * { margin-block: 0 !important; min-width: 0; }
    .head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: start; gap: 10px; }
    .tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 14px 0 6px; }
    .tile { all: unset; box-sizing: border-box; cursor: pointer; display: grid; gap: 4px; min-height: 44px; padding: 12px 14px; border-radius: 12px; background: var(--au-surface, #fff); color: var(--au-text); border: 1px solid var(--au-border); border-top: 3px solid var(--au-border); transition: background-color .15s, border-color .15s; }
    .tile:hover { border-color: var(--c); }
    .tile:focus-visible { outline: 2px solid var(--c); outline-offset: 2px; }
    .tile.on { border-color: color-mix(in srgb, var(--c) 35%, transparent); border-top-color: var(--c); background: color-mix(in srgb, var(--c) 8%, var(--au-surface, #fff)); }
    .tile-label { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--au-muted); }
    .box { width: 12px; height: 12px; border-radius: 3px; border: 2px solid var(--c); box-sizing: border-box; }
    .tile.on .box { background: var(--c); }
    .tile-value { font-size: 26px; font-weight: 500; line-height: 1.2; font-variant-numeric: tabular-nums; }
    .tile-note { font-size: 12px; color: var(--au-muted); }
    @media (prefers-reduced-motion: reduce) { .tile { transition: none; } }
    @media (max-width: 720px) { .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .plot { position: relative; }
    .chart { width: 100%; height: auto; display: block; }
    .chart .axis { fill: var(--au-muted); font-size: 11px; }
    .chart .grid { stroke: var(--au-border); }
    .chart .line { fill: none; stroke-width: 2.25; stroke-linejoin: round; stroke-linecap: round; }
    .chart .cross { stroke: var(--au-muted); stroke-dasharray: 3 3; }
    .tip { position: absolute; top: 8px; transform: translateX(12px); background: var(--au-surface, #fff); border: 1px solid var(--au-border); border-radius: 10px; box-shadow: 0 8px 24px rgba(15,23,42,.12); padding: 8px 10px; font-size: 12px; display: grid; gap: 4px; pointer-events: none; white-space: nowrap; z-index: 1; }
    .tip.flip { transform: translateX(calc(-100% - 12px)); }
    .tip i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 6px; }
    .seg { display: inline-flex; gap: 2px; padding: 3px; border-radius: 10px; background: var(--au-surface-muted, #f1f5f9); }
    .seg-btn { all: unset; box-sizing: border-box; cursor: pointer; min-height: 32px; padding: 6px 12px; border-radius: 8px; font-size: 13px; font-weight: 500; color: var(--au-muted); white-space: nowrap; }
    .seg-btn:hover { color: var(--au-text); }
    .seg-btn:focus-visible { outline: 2px solid var(--au-brand); outline-offset: 1px; }
    .seg-btn.is-active { background: var(--au-surface, #fff); color: var(--au-text); box-shadow: 0 1px 3px rgba(15,23,42,.12); }
    .grid { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(300px, 1fr); gap: 14px; align-items: start; }
    .grid > :only-child { grid-column: 1 / -1; }
    @media (max-width: 1100px) { .grid { grid-template-columns: minmax(0, 1fr); } }
    .card { margin: 0 !important; display: grid; gap: 12px; align-content: start; }
    .side { display: grid; gap: 14px; }
    .card-head, .card-foot { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; }
    .card-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .card-title h2 { margin: 0; }
    .count { min-width: 24px; padding: 2px 8px; border-radius: 999px; background: var(--au-surface-muted, #f1f5f9); color: var(--au-muted); font-size: 12px; text-align: center; font-variant-numeric: tabular-nums; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip { all: unset; box-sizing: border-box; cursor: pointer; min-height: 32px; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--au-border); font-size: 13px; color: var(--au-muted); transition: background-color .15s, color .15s; }
    .chip:hover { color: var(--au-text); }
    .chip:focus-visible { outline: 2px solid var(--c); outline-offset: 2px; }
    .chip.on { border-color: var(--c); color: var(--c); background: color-mix(in srgb, var(--c) 9%, transparent); font-weight: 500; }
    .rank { list-style: none; margin: 0; padding: 0; display: grid; }
    .rank-row { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 10px 4px; border-top: 1px solid var(--au-border); }
    .rank-row:first-child { border-top: 0; }
    .rank-row:hover { background: var(--au-surface-muted, #f8fafc); }
    .rank-n { width: 26px; height: 26px; border-radius: 8px; display: grid; place-items: center; font-size: 12px; font-weight: 500; color: var(--au-muted); background: var(--au-surface-muted, #f1f5f9); font-variant-numeric: tabular-nums; }
    .rank-main { display: grid; gap: 6px; min-width: 0; }
    .rank-key { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
    .bar { height: 6px; border-radius: 999px; background: var(--au-surface-muted, #eef2f7); overflow: hidden; }
    .bar > span { display: block; height: 100%; border-radius: inherit; }
    .rank-figs { display: grid; grid-template-columns: repeat(4, 64px); gap: 4px; margin: 0; text-align: right; }
    .rank-figs dt { font-size: 11px; color: var(--au-muted); }
    .rank-figs dd { margin: 0; font-size: 13px; font-variant-numeric: tabular-nums; color: var(--au-muted); }
    .rank-figs .on dd { color: var(--au-text); font-weight: 500; }
    @media (max-width: 640px) { .rank-row { grid-template-columns: 28px minmax(0, 1fr); } .rank-figs { grid-column: 2; grid-template-columns: repeat(4, 1fr); text-align: left; } }
    .items { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
    .item { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--au-border); border-radius: 10px; }
    .item--stack { display: grid; justify-content: stretch; }
    .item-main { display: grid; gap: 2px; min-width: 0; }
    .item-main > :first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
    .eval { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; }
    .delta { font-variant-numeric: tabular-nums; font-size: 13px; }
    .pill { padding: 3px 10px; border-radius: 999px; font-size: 12px; white-space: nowrap; background: var(--au-surface-muted, #f1f5f9); color: var(--au-muted); }
    .pill--data { color: var(--au-text); }
    .pill[data-tone="higher"] { background: #e6f4ea; color: #137333; }
    .pill[data-tone="lower"] { background: #fce8e6; color: #a50e0e; }
    .muted { color: var(--au-muted); }
    .small { font-size: 12px; margin: 0; }
    @media (prefers-reduced-motion: reduce) { .chip { transition: none; } }
    .note { color: var(--au-muted); font-size: var(--au-fs-metadata); margin: 8px 0 0; }
    .cell { max-width: 300px; overflow-wrap: anywhere; }
  `],
  template: `
    @if (failed(); as reason) { <div class="au-banner au-banner--error" role="alert"><app-icon name="warning"></app-icon><span class="au-banner__text">{{ reason }}</span><button class="au-banner__action" type="button" (click)="load()">{{ 'Reintentar' | t }}</button></div> }
    @if (data(); as d) {
      @if (d.organic; as o) {
        <section class="au-panel au-panel--padded" aria-labelledby="pf-title">
          <div class="advanced-card-header head">
            <div><h2 class="au-panel__title" id="pf-title">{{ 'Rendimiento en la Búsqueda de Google' | t }}</h2><p>Del {{ o.from | date: 'd/MM/y' }} al {{ o.through | date: 'd/MM/y' }} · {{ 'Tipo de búsqueda: web' | t }}</p></div>
            <div class="seg" role="group" [attr.aria-label]="'Periodo' | t">@for (option of ranges; track option.days) { <button class="seg-btn" type="button" [class.is-active]="days() === option.days" [attr.aria-pressed]="days() === option.days" (click)="period(option.days)">{{ option.label | t }}</button> }</div>
          </div>
          <div class="tiles" role="group" [attr.aria-label]="'Métricas del gráfico' | t">
            @for (m of metrics; track m.key) {
              <button type="button" class="tile" [class.on]="active().has(m.key)" [style.--c]="m.color" [attr.aria-pressed]="active().has(m.key)" (click)="toggle(m.key)">
                <span class="tile-label"><span class="box" aria-hidden="true"></span>{{ m.label | t }}</span>
                <span class="tile-value">{{ total(m.key) }}</span>
                <span class="tile-note">{{ change(m.key) }}</span>
              </button>
            }
          </div>
          @if (d.series.length > 1) {
            <div class="plot" (mouseleave)="hover.set(null)">
              <svg class="chart" [attr.viewBox]="'0 0 ' + width + ' ' + (height + 28)" role="img" [attr.aria-label]="'Evolución diaria de ' + activeLabels()" (mousemove)="move($event)">
                @for (y of [0, 0.25, 0.5, 0.75, 1]; track y) { <line class="grid" [attr.x1]="pad" [attr.x2]="width - pad" [attr.y1]="8 + y * height" [attr.y2]="8 + y * height" /> }
                @for (m of shown(); track m.key; let i = $index) {
                  @if (i < 2) { <text class="axis" [attr.x]="i === 0 ? pad - 6 : width - pad + 6" y="12" [attr.text-anchor]="i === 0 ? 'end' : 'start'" [style.fill]="m.color">{{ format(m.key, m.top) }}</text> }
                  <polyline class="line" [style.stroke]="m.color" [attr.points]="m.points" />
                }
                @for (tick of ticks(); track tick.x) { <text class="axis" [attr.x]="tick.x" [attr.y]="height + 26" text-anchor="middle">{{ tick.date | date: 'd MMM' }}</text> }
                @if (hover(); as h) {
                  <line class="cross" [attr.x1]="h.x" [attr.x2]="h.x" y1="8" [attr.y2]="height + 8" />
                  @for (m of shown(); track m.key) { <circle [attr.cx]="h.x" [attr.cy]="m.ys[h.index]" r="4" [style.fill]="m.color" /> }
                }
              </svg>
              @if (hover(); as h) {
                <div class="tip" [style.left.%]="(h.x / width) * 100" [class.flip]="h.x > width * 0.6">
                  <b>{{ d.series[h.index].date | date: 'EEE, d MMM y' }}</b>
                  @for (m of shown(); track m.key) { <span><i [style.background]="m.color"></i>{{ m.label | t }} <b>{{ format(m.key, value(m.key, d.series[h.index])) }}</b></span> }
                </div>
              }
            </div>
            <details><summary>{{ 'Ver los datos por día en tabla' | t }}</summary>
              <div class="au-table-wrap au-table-wrap--scrollable" role="region" [attr.aria-label]="'Datos por día' | t" tabindex="0"><table class="au-table au-table--compact"><thead><tr><th scope="col">{{ 'Día' | t }}</th>@for (m of metrics; track m.key) { <th scope="col" class="au-num">{{ m.label | t }}</th> }</tr></thead><tbody>@for (row of d.series; track row.date) { <tr><td>{{ row.date | date: 'd/MM/y' }}</td>@for (m of metrics; track m.key) { <td class="au-num">{{ format(m.key, value(m.key, row)) }}</td> }</tr> }</tbody></table></div>
            </details>
          }
          @if (o.current.days < o.days) { <p class="note">Solo hay {{ o.current.days }} de {{ o.days }} días guardados: los totales son parciales.</p> }
        </section>
      } @else {
        <section class="au-panel au-panel--padded"><app-empty-state icon="activity" [title]="'Sin datos de rendimiento' | t" text="Los resultados observados vienen de Search Console. Hasta conectarlo no se puede saber cómo va cada página."><a class="au-btn au-btn--primary au-btn--sm" routerLink="/studio/settings/seo" [queryParams]="{ tab: 'data' }">{{ 'Conectar Search Console' | t }}</a></app-empty-state></section>
      }
      <div class="grid">
        @if (d.organic) {
        <section class="au-panel au-panel--padded card" [attr.aria-label]="'Consultas y páginas' | t">
          <div class="card-head">
            <div class="seg" role="tablist" [attr.aria-label]="'Dimensión' | t">
              <button class="seg-btn" role="tab" type="button" [class.is-active]="dimension() === 'query'" [attr.aria-selected]="dimension() === 'query'" (click)="dimension.set('query')">{{ 'Consultas' | t }}</button>
              <button class="seg-btn" role="tab" type="button" [class.is-active]="dimension() === 'page'" [attr.aria-selected]="dimension() === 'page'" (click)="dimension.set('page')">{{ 'Páginas' | t }}</button>
            </div>
            <div class="chips" role="group" [attr.aria-label]="'Ordenar por' | t">@for (m of metrics; track m.key) { <button type="button" class="chip" [class.on]="sort() === m.key" [style.--c]="m.color" [attr.aria-pressed]="sort() === m.key" (click)="sort.set(m.key)">{{ m.short }}</button> }</div>
          </div>
          <ol class="rank" [attr.aria-label]="dimension() === 'query' ? 'Consultas principales' : 'Páginas principales'">
            @for (row of tableRows(); track row.key; let n = $index) {
              <li class="rank-row">
                <span class="rank-n">{{ n + 1 }}</span>
                <div class="rank-main">
                  <span class="rank-key">@if (dimension() === 'page') { <a [href]="row.key" [title]="row.key" target="_blank" rel="noopener noreferrer">{{ path(row.key) }}</a> } @else { {{ row.key }} }</span>
                  <span class="bar" aria-hidden="true"><span [style.width.%]="share(row)" [style.background]="sortColor()"></span></span>
                </div>
                <dl class="rank-figs">@for (m of metrics; track m.key) { <div [class.on]="sort() === m.key"><dt>{{ m.short }}</dt><dd>{{ format(m.key, value(m.key, row)) }}</dd></div> }</dl>
              </li>
            } @empty { <li class="muted">{{ 'Sin datos en el periodo.' | t }}</li> }
          </ol>
          <div class="card-foot">
            @if (dimension() === 'query') { <p class="note">{{ 'Google oculta las consultas menos frecuentes: no suman el total.' | t }}</p> } @else { <span></span> }
            @if (allRows().length > rows) { <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="expanded.set(!expanded())">{{ expanded() ? 'Ver menos' : 'Ver las ' + allRows().length }}</button> }
          </div>
        </section>
        }
        <div class="side">
          <section class="au-panel au-panel--padded card" aria-labelledby="pf-new">
            <div class="card-title"><h2 class="au-panel__title" id="pf-new">{{ 'Contenido nuevo' | t }}</h2><span class="count">{{ d.newContent.length }}</span></div>
            <p class="muted small">{{ 'Publicado con Auctorio en los últimos 180 días.' | t }}</p>
            @if (d.newContent.length) {
              <ul class="items">@for (row of d.newContent; track row.id) {
                <li class="item">
                  <div class="item-main">@if (row.project; as project) { <a [routerLink]="['/studio/content', project.id]">{{ project.title }}</a> } @else { <span>{{ path(row.externalUrl) }}</span> }<span class="muted small">{{ row.publishedAt | date: 'd MMM y' }}</span></div>
                  @if (row.clicks === null) { <span class="pill">{{ 'Sin datos aún' | t }}</span> } @else { <span class="pill pill--data" [title]="'Clics · impresiones' | t"><b>{{ row.clicks | number }}</b> clics · {{ row.impressions | number }} impr.</span> }
                </li> }</ul>
            } @else { <app-empty-state icon="content" [title]="'Nada publicado todavía' | t" text="Los artículos publicados con Auctorio aparecen aquí con sus resultados."></app-empty-state> }
          </section>
          <section class="au-panel au-panel--padded card" aria-labelledby="pf-done">
            <div class="card-title"><h2 class="au-panel__title" id="pf-done">{{ 'Oportunidades ejecutadas' | t }}</h2><span class="count">{{ d.history.length }}</span></div>
            <p class="muted small">{{ d.outcomes.note }}</p>
            @if (d.history.length) {
              <ul class="items">@for (row of d.history; track row.id) {
                <li class="item item--stack">
                  <div class="item-main"><span class="item-title">{{ row.opportunity?.topic ?? row.query ?? (row.url ? path(row.url) : '—') }}</span><span class="muted small">{{ actions[row.action] ?? row.action }} · {{ row.actedAt | date: 'd MMM y' }}</span></div>
                  @if (row.evaluation; as e) {
                    <div class="eval"><span class="delta">{{ e.pre.clicks | number }} → <b>{{ e.post.clicks | number }}</b> {{ 'clics' | t }} <span class="muted">({{ e.window }} d)</span></span><span class="pill" [attr.data-tone]="e.outcome">{{ outcomes[e.outcome] }}</span></div>
                    @if (e.uncertainty.length) { <span class="muted small">{{ e.uncertainty[0] }}</span> }
                  } @else { <span class="pill">{{ 'Midiendo: aún no hay 28 días' | t }}</span> }
                </li> }</ul>
            } @else { <app-empty-state icon="competency" [title]="'Ninguna oportunidad ejecutada' | t" text="Al publicar o marcar como hecha una oportunidad empieza su medición a 28, 56 y 90 días."></app-empty-state> }
          </section>
        </div>
        </div>
    } @else if (!failed()) { <div class="au-skeleton-list" [attr.aria-label]="'Cargando rendimiento' | t">@for (row of [1, 2, 3]; track row) { <div class="au-skeleton" style="height: 120px"></div> }</div> }
  `,
})
export class SeoPerformanceComponent {
  private readonly api = inject(SeoIntelligenceApiService);
  private readonly app = inject(AppContextService);

  readonly actions = SEO_ACTIONS;
  readonly outcomes = SEO_OUTCOMES;
  readonly path = urlPath;
  readonly width = WIDTH;
  readonly height = HEIGHT;
  readonly pad = PAD;
  readonly rows = ROWS;
  readonly metrics = METRICS;
  readonly ranges = RANGES;
  readonly days = signal<Range>(28);
  readonly data = signal<SeoPerformance | null>(null);
  readonly failed = signal('');
  readonly active = signal(new Set<Metric>(['clicks', 'impressions']));
  readonly hover = signal<{ index: number; x: number } | null>(null);
  readonly dimension = signal<'query' | 'page'>('query');
  readonly sort = signal<Metric>('clicks');
  readonly expanded = signal(false);
  readonly value = (metric: Metric, row: Figures) => metricValue(metric, row);

  readonly activeLabels = computed(() => METRICS.filter((m) => this.active().has(m.key)).map((m) => m.label.toLowerCase()).join(', '));
  /** Each active metric on its own scale; position is drawn upside down, best at the top. */
  readonly shown = computed(() => {
    const series = this.data()?.series ?? [];
    return METRICS.filter((m) => this.active().has(m.key)).map((m) => {
      const values = series.map((row) => metricValue(m.key, row));
      const top = Math.max(m.key === 'position' ? 1 : 0, ...values.filter((v): v is number => v !== null)) || 1;
      const ys = values.map((v) => 8 + (v === null ? HEIGHT : m.key === 'position' ? ((v - 1) / Math.max(1, top - 1)) * HEIGHT : HEIGHT - (v / top) * HEIGHT));
      return { ...m, top, ys, points: ys.map((y, index) => `${this.x(index, series.length)},${y}`).join(' ') };
    });
  });
  readonly ticks = computed(() => {
    const series = this.data()?.series ?? [];
    const step = Math.max(1, Math.ceil(series.length / 7));
    return series.flatMap((row, index) => (index % step === 0 ? [{ date: row.date, x: this.x(index, series.length) }] : []));
  });
  readonly allRows = computed(() => {
    const d = this.data();
    const rows = this.dimension() === 'query' ? (d?.queries ?? []).map((row) => ({ ...row, key: row.query })) : (d?.pages ?? []).map((row) => ({ ...row, key: row.page }));
    const metric = this.sort();
    // Lower position is better, so it sorts ascending like Search Console.
    const rank = (row: Figures) => metricValue(metric, row) ?? (metric === 'position' ? Infinity : -Infinity);
    return [...rows].sort((a, b) => (metric === 'position' ? rank(a) - rank(b) : rank(b) - rank(a)));
  });
  readonly sortColor = computed(() => METRICS.find((m) => m.key === this.sort())!.color);
  /** Bar length against the best row, inverted for position (lower is better). */
  readonly share = (row: Figures): number => {
    const metric = this.sort();
    const values = this.allRows().map((r) => metricValue(metric, r) ?? 0).filter((v) => v > 0);
    const v = metricValue(metric, row) ?? 0;
    if (!v || !values.length) return 0;
    return metric === 'position' ? (Math.min(...values) / v) * 100 : (v / Math.max(...values)) * 100;
  };
  readonly tableRows = computed(() => this.allRows().slice(0, this.expanded() ? undefined : ROWS));

  private x(index: number, length: number): number {
    return PAD + (index / Math.max(1, length - 1)) * (WIDTH - 2 * PAD);
  }

  constructor() {
    effect(() => {
      if (this.app.activeSite()?.id) void this.load();
    });
  }

  period(days: Range): void {
    this.days.set(days);
    this.hover.set(null);
  }

  toggle(metric: Metric): void {
    const next = new Set(this.active());
    if (next.has(metric)) next.delete(metric);
    else next.add(metric);
    this.active.set(next);
  }

  move(event: MouseEvent): void {
    const length = this.data()?.series.length ?? 0;
    const box = (event.currentTarget as SVGElement).getBoundingClientRect();
    if (!length || !box.width) return;
    const x = ((event.clientX - box.left) / box.width) * WIDTH;
    const index = Math.min(length - 1, Math.max(0, Math.round(((x - PAD) / (WIDTH - 2 * PAD)) * (length - 1))));
    this.hover.set({ index, x: this.x(index, length) });
  }

  format(metric: Metric, value: number | null): string {
    if (value === null) return '—';
    if (metric === 'ctr') return `${(value * 100).toLocaleString('es-ES', { maximumFractionDigits: 1 })} %`;
    if (metric === 'position') return value.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return value >= 10_000 ? `${(value / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1 })} mil` : value.toLocaleString('es-ES');
  }

  total(metric: Metric): string {
    const current = this.data()?.organic?.current;
    return current ? this.format(metric, metricValue(metric, current)) : '—';
  }

  change(metric: Metric): string {
    const organic = this.data()?.organic;
    const now = organic ? metricValue(metric, organic.current) : null;
    const before = organic?.previous ? metricValue(metric, organic.previous) : null;
    if (now === null || before === null) return 'Sin periodo anterior completo';
    const delta = now - before;
    const sign = delta >= 0 ? '+' : '−';
    if (metric === 'ctr') return `${sign}${Math.abs(delta * 100).toLocaleString('es-ES', { maximumFractionDigits: 1 })} pp vs. anterior`;
    if (metric === 'position') return `${sign}${Math.abs(delta).toLocaleString('es-ES', { maximumFractionDigits: 1 })} vs. anterior`;
    return before ? `${sign}${Math.abs((delta / before) * 100).toLocaleString('es-ES', { maximumFractionDigits: 0 })} % vs. anterior` : 'Sin periodo anterior';
  }

  async load(): Promise<void> {
    const siteId = this.app.activeSite()?.id;
    const days = this.days();
    if (!siteId) return;
    try {
      const data = await firstValueFrom(this.api.performance(siteId, days));
      if (siteId !== this.app.activeSite()?.id || days !== this.days()) return;
      this.failed.set('');
      this.data.set(data);
    } catch (error) {
      this.failed.set(seoError(error, 'No se ha podido cargar el rendimiento.'));
    }
  }
}
