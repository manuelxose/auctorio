import { TPipe } from '../services/studio-i18n.service';
import { CommonModule } from '@angular/common';
import { Component, OnDestroy, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { seoError } from '../components/seo-labels';
import { AppEmptyStateComponent } from '../components/ui/app-empty-state.component';
import { AppIconComponent } from '../components/ui/app-icon.component';
import { AppContextService } from '../services/app-context.service';
import { Competitor, CompetitorsApiService, ContentOpportunity, CoverageComparison } from '../services/competitors-api.service';
import { EditorialContextService } from '../services/editorial-context.service';
import { ToastService } from '../services/toast.service';
import { apiErrorMessage } from '../services/api-error';

const KIND_LABEL: Record<string, string> = {
  missing_topic: 'Tema sin cubrir',
  improve_existing: 'Mejorar artículo',
  underdeveloped_cluster: 'Tema con poca cobertura',
  differentiated_angle: 'Enfoque diferenciado',
  cannibalization_risk: 'Riesgo de canibalización',
};

@Component({
  selector: 'app-competitors-page',
  standalone: true,
  imports: [TPipe, CommonModule, FormsModule, AppIconComponent, AppEmptyStateComponent, RouterLink],
  styleUrls: ['./competitors-page.component.css'],
  template: `
    <section class="au-page advanced-page cp-page">
      <header class="au-page__header">
        <div>
          <h1 class="au-page__title">{{ 'Competidores' | t }}</h1>
          <p class="au-page__subtitle">{{ 'Comparación documentada: qué cubren, qué falta en tu sitio y qué merece producir.' | t }}</p>
        </div>
        <div class="au-page__actions" *ngIf="canEdit()">
          <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="busy()" (click)="run('coverage')"><app-icon name="refresh"></app-icon>{{ busy() === 'coverage' ? 'Comparando…' : 'Comparar cobertura' }}</button>
          <button class="au-btn au-btn--primary au-btn--sm" type="button" [disabled]="busy()" (click)="run('discover')"><app-icon name="search"></app-icon>{{ busy() === 'discover' ? 'Buscando…' : 'Descubrir' }}</button>
        </div>
      </header>

      <div class="au-banner au-banner--error" role="alert" *ngIf="failed() as reason"><app-icon name="warning"></app-icon><span class="au-banner__text">{{ reason }}</span><button class="au-banner__action" type="button" (click)="reload()">{{ 'Reintentar' | t }}</button></div>
      <div class="au-skeleton-list" [attr.aria-label]="'Cargando competidores' | t" *ngIf="!loaded() && !failed()"><div class="au-skeleton" style="height: 72px"></div><div class="au-skeleton" style="height: 72px"></div></div>

      <ng-container *ngIf="tab() === 'shortlist'">
        <dl class="advanced-kpis" [attr.aria-label]="'Métricas de competidores' | t" *ngIf="loaded()">
          <div class="au-stat"><dt class="au-stat__label">{{ 'Competidores' | t }}</dt><dd class="au-stat__value">{{ competitors().length }}</dd><dd class="au-stat__note">{{ 'Lista de trabajo' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Aceptados' | t }}</dt><dd class="au-stat__value">{{ acceptedCount() }}</dd><dd class="au-stat__note">{{ 'Aportan cobertura' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Por valorar' | t }}</dt><dd class="au-stat__value">{{ suggestedCount() }}</dd><dd class="au-stat__note">{{ 'Pendientes de revisión' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Huecos de contenido' | t }}</dt><dd class="au-stat__value">{{ openOpportunities().length }}</dd><dd class="au-stat__note">{{ 'Por valorar' | t }}</dd></div>
        </dl>

        <section class="au-panel au-panel--padded">
          <div class="advanced-card-header advanced-card-header--row">
            <div><h2>{{ 'Competidores observados' | t }}</h2><p>{{ 'Descubiertos o añadidos por el usuario, con aceptación explícita' | t }}</p></div>
            <button class="au-btn au-btn--secondary au-btn--sm" type="button" *ngIf="canEdit()" [attr.aria-expanded]="showAdd()" (click)="showAdd.set(!showAdd())"><app-icon name="plus"></app-icon>{{ 'Añadir manualmente' | t }}</button>
          </div>
          <form class="au-field-grid cp-form" *ngIf="showAdd()" (ngSubmit)="add()">
            <label class="au-field"><span class="au-field__label">{{ 'URL o dominio del competidor' | t }}</span><input class="au-input" name="url" required [(ngModel)]="draft.url" /></label>
            <label class="au-field"><span class="au-field__label">{{ 'Nombre (opcional)' | t }}</span><input class="au-input" name="name" [(ngModel)]="draft.name" /></label>
            <label class="au-field"><span class="au-field__label">{{ 'Notas' | t }}</span><input class="au-input" name="notes" [(ngModel)]="draft.notes" /></label>
            <div class="cp-actions"><button class="au-btn au-btn--primary au-btn--sm" type="submit" [disabled]="!draft.url.trim()">{{ 'Añadir competidor' | t }}</button></div>
          </form>
          <form class="au-toolbar advanced-filter-bar" role="search" (ngSubmit)="search.set(searchText)">
            <label class="au-search au-flex-1"><app-icon name="search"></app-icon><input class="au-search__input" type="search" name="search" [attr.aria-label]="'Buscar competidor' | t" [placeholder]="'Buscar competidor…' | t" [(ngModel)]="searchText" /></label>
            <select class="au-select" name="status" [attr.aria-label]="'Estado del competidor' | t" [ngModel]="statusFilter()" (ngModelChange)="statusFilter.set($event)">
              <option value="">{{ 'Todos' | t }}</option><option value="accepted">{{ 'Aceptados' | t }}</option><option value="suggested">{{ 'Sugeridos' | t }}</option><option value="paused">{{ 'Pausados' | t }}</option><option value="rejected">{{ 'Rechazados' | t }}</option>
            </select>
            <button class="au-btn au-btn--ghost au-btn--sm" type="submit">{{ 'Filtrar' | t }}</button>
          </form>
          <app-empty-state *ngIf="unavailableReason() === 'site_without_base_url'" icon="competency" [title]="'Este sitio aún no tiene dirección web' | t" text="Conéctalo para descubrir competidores."></app-empty-state>
          <app-empty-state *ngIf="loaded() && !shown().length && !unavailableReason()" icon="competency" [title]="competitors().length ? 'Ningún competidor coincide' : 'Aún no hay competidores'" [text]="competitors().length ? 'Cambia la búsqueda o el estado.' : 'Descubre competidores a partir de la evidencia del sitio o añade uno manualmente.'"></app-empty-state>
          <div class="au-panel au-table-wrap au-table-wrap--scrollable" tabindex="0" role="region" [attr.aria-label]="'Competidores observados' | t" *ngIf="shown().length">
            <table class="au-table au-table--keep-columns cp-table">
              <thead><tr>
                <th scope="col">{{ 'Competidor' | t }}</th><th scope="col">{{ 'Estado' | t }}</th>
                <th scope="col" class="au-num">{{ 'Páginas' | t }}</th><th scope="col" class="au-num">{{ 'Palabras en común' | t }}</th>
                <th scope="col">{{ 'Investigado' | t }}</th><th scope="col"><span class="au-sr-only">{{ 'Acciones' | t }}</span></th>
              </tr></thead>
              <tbody>
                <ng-container *ngFor="let c of shown(); trackBy: trackId">
                  <tr>
                    <td class="cp-name">
                      <strong>{{ c.name }}</strong>
                      <a class="au-cell-title__meta" [href]="'https://' + c.domain" target="_blank" rel="noopener noreferrer">{{ c.domain }}</a>
                      <span class="au-cell-title__meta cp-summary">{{ c.notes || c.evidence?.[0]?.note || (originLabel(c.origin) | t) }}</span>
                    </td>
                    <td><span class="au-badge" [class.au-badge--success]="c.status === 'accepted'" [class.au-badge--warning]="c.status === 'suggested' || c.status === 'paused'">{{ competitorLabels[c.status] | t }}</span></td>
                    <td class="au-num">{{ c.snapshotsCount }}</td>
                    <td class="au-num">{{ c.keywordOverlap ?? '—' }}</td>
                    <td [class.cp-stale]="stale(c)">{{ lastResearch(c) ? (lastResearch(c) | date: 'd MMM y') : ('Sin investigar' | t) }}</td>
                    <td><div class="row-action">
                      <button class="au-btn au-btn--secondary au-btn--sm" type="button" *ngIf="canEdit() && (c.status === 'suggested' || c.status === 'paused' || c.status === 'rejected')" (click)="setStatus(c, 'accepted')">{{ (c.status === 'paused' ? 'Reanudar' : 'Aceptar') | t }}</button>
                      <button class="au-btn au-btn--ghost au-btn--sm" type="button" *ngIf="canEdit() && c.status === 'suggested'" (click)="setStatus(c, 'rejected')">{{ 'Rechazar' | t }}</button>
                      <button class="au-btn au-btn--ghost au-btn--sm" type="button" *ngIf="canEdit() && c.status === 'accepted'" (click)="setStatus(c, 'paused')">{{ 'Pausar' | t }}</button>
                      <button class="au-btn au-btn--ghost au-btn--sm" type="button" *ngIf="canEdit()" [attr.aria-expanded]="editId() === c.id" (click)="startEdit(c)">{{ 'Editar' | t }}</button>
                      <button class="au-btn au-btn--ghost au-btn--sm" type="button" [attr.aria-expanded]="detailId() === c.id" (click)="detailId.set(detailId() === c.id ? null : c.id)">{{ 'Detalles' | t }}</button>
                    </div></td>
                  </tr>
                  <tr class="cp-extra" *ngIf="detailId() === c.id"><td colspan="6">
                    <div class="cp-actions"><span class="au-badge" [class.au-badge--success]="c.verification === 'verified'">{{ (c.verification === 'verified' ? 'Verificado' : 'Por verificar') | t }}</span><span class="au-badge">{{ '{n} huecos de contenido' | t: { n: c.opportunitiesCount } }}</span></div>
                    <p>{{ originLabel(c.origin) | t }}<span *ngIf="c.overlapScore !== null"> · {{ 'Coincidencia' | t }} {{ c.overlapScore | percent }}</span></p>
                    <div class="cp-actions" *ngIf="c.overlapTopics?.length"><span class="au-badge" *ngFor="let topic of c.overlapTopics">{{ overlapLabel(topic) | t }}</span></div>
                    <ul class="cp-ev" *ngIf="c.evidence?.length"><li *ngFor="let e of c.evidence!.slice(0, 4)">{{ e.note }} <a *ngIf="e.url" [href]="e.url" target="_blank" rel="noopener noreferrer">{{ 'Fuente' | t }}</a></li></ul>
                    <p class="au-error" *ngIf="c.lastError">{{ c.lastError }}</p>
                    <button class="au-btn au-btn--ghost au-btn--sm cp-danger" type="button" *ngIf="canEdit()" (click)="setStatus(c, 'removed')">{{ 'Retirar' | t }}</button>
                  </td></tr>
                  <tr class="cp-extra" *ngIf="editId() === c.id"><td colspan="6">
                    <form class="au-field-grid cp-form" (ngSubmit)="saveEdit(c)">
                      <label class="au-field"><span class="au-field__label">{{ 'Nombre' | t }}</span><input class="au-input" name="name" [(ngModel)]="edit.name" /></label>
                      <label class="au-field"><span class="au-field__label">{{ 'URL del feed' | t }}</span><input class="au-input" name="feed" [(ngModel)]="edit.feedUrl" /></label>
                      <label class="au-field"><span class="au-field__label">{{ 'URL del sitemap' | t }}</span><input class="au-input" name="sitemap" [(ngModel)]="edit.sitemapUrl" /></label>
                      <label class="au-field"><span class="au-field__label">{{ 'Notas' | t }}</span><input class="au-input" name="notes" [(ngModel)]="edit.notes" /></label>
                      <div class="cp-actions"><button class="au-btn au-btn--primary au-btn--sm" type="submit">{{ 'Guardar' | t }}</button></div>
                    </form>
                  </td></tr>
                </ng-container>
              </tbody>
            </table>
          </div>
        </section>
      </ng-container>

      <div class="advanced-stack" *ngIf="tab() === 'coverage'">
        <p class="advanced-note cp-note"><app-icon name="info"></app-icon><span>{{ 'Compara tus páginas con una muestra de cada competidor aceptado. Tus páginas salen del' | t }} <a routerLink="/studio/site-intelligence" [queryParams]="{ tab: 'crawl' }">{{ 'inventario del sitio' | t }}</a>{{ '; los huecos se valoran en' | t }} <a routerLink="/studio/seo-opportunities">{{ 'Oportunidades SEO' | t }}</a></span></p>
        <section class="au-panel au-panel--padded">
          <div class="advanced-card-header advanced-card-header--row">
            <div><h2>{{ 'Matriz de cobertura temática' | t }}</h2><p>{{ 'Agrupación por tópico para localizar vacíos y oportunidades' | t }}</p></div>
            <button class="au-btn au-btn--secondary au-btn--sm" type="button" *ngIf="canEdit()" [disabled]="busy()" (click)="run('coverage')"><app-icon name="refresh"></app-icon>{{ 'Actualizar muestra' | t }}</button>
          </div>
          <ng-container *ngIf="coverage() as matrix">
            <div class="au-panel au-table-wrap au-table-wrap--scrollable" tabindex="0" role="region" [attr.aria-label]="'Comparación de cobertura' | t" *ngIf="matrix.topics.length && matrix.competitors.length">
              <table class="au-table au-table--keep-columns">
                <caption>{{ matrix.sampledCompetitorPages }} páginas de competidores en la muestra · {{ matrix.sitePages }} páginas propias</caption>
                <thead><tr><th scope="col">{{ 'Pilar' | t }}</th><th scope="col">{{ 'Tu sitio' | t }}</th><th scope="col" *ngFor="let c of matrix.competitors">{{ c.name }}</th><th scope="col">{{ 'Acción' | t }}</th></tr></thead>
                <tbody>
                  <ng-container *ngFor="let row of matrix.topics">
                    <tr>
                      <td><strong>{{ row.topic }}</strong></td><td>{{ row.sitePages }}</td>
                      <td *ngFor="let c of matrix.competitors" [class.cp-danger]="row.sitePages === 0 && (row.competitorPages[c.id] || 0) > 0">{{ row.competitorPages[c.id] || 0 }}</td>
                      <td class="au-table__actions"><button class="au-btn au-btn--ghost au-btn--sm" type="button" [attr.aria-expanded]="coverageTopic() === row.topic" (click)="coverageTopic.set(coverageTopic() === row.topic ? null : row.topic)">{{ 'Ver brechas' | t }}</button></td>
                    </tr>
                    <tr *ngIf="coverageTopic() === row.topic">
                      <td [attr.colspan]="matrix.competitors.length + 3">
                        <p *ngIf="!row.siteSampleUrls.length">{{ 'La muestra de este tema no incluye páginas propias.' | t }}</p>
                        <ul class="cp-ev" *ngIf="row.siteSampleUrls.length"><li *ngFor="let url of row.siteSampleUrls"><a [href]="url" target="_blank" rel="noopener">{{ url }}</a></li></ul>
                        <a class="au-btn au-btn--secondary au-btn--sm" routerLink="." [queryParams]="{ tab: 'opportunities', topic: row.topic }">{{ 'Ver huecos del tema' | t }}</a>
                      </td>
                    </tr>
                  </ng-container>
                </tbody>
              </table>
            </div>
          </ng-container>
          <app-empty-state *ngIf="loaded() && (!coverage()?.topics?.length || !coverage()?.competitors?.length)" icon="competency" [title]="'Aún no hay cobertura comparable' | t" text="Acepta un competidor y actualiza la muestra para comparar los temas." />
        </section>
      </div>

      <ng-container *ngIf="tab() === 'opportunities'">
        <dl class="advanced-kpis" [attr.aria-label]="'Métricas de huecos de contenido' | t" *ngIf="loaded()">
          <div class="au-stat"><dt class="au-stat__label">{{ 'Huecos abiertos' | t }}</dt><dd class="au-stat__value">{{ openOpportunities().length }}</dd><dd class="au-stat__note">{{ 'Revisar evidencia' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Mejoras de artículo' | t }}</dt><dd class="au-stat__value">{{ improvementCount() }}</dd><dd class="au-stat__note">{{ 'Actualizar una página existente' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'En seguimiento' | t }}</dt><dd class="au-stat__value">{{ monitoringCount() }}</dd><dd class="au-stat__note">{{ 'Pendientes de decisión' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Propuestas en plan' | t }}</dt><dd class="au-stat__value">{{ plannedCount() }}</dd><dd class="au-stat__note">{{ 'Vinculadas a una oportunidad' | t }}</dd></div>
        </dl>

        <section class="au-panel au-panel--padded">
          <div class="advanced-card-header advanced-card-header--row"><div><h2 class="au-panel__title">{{ 'Huecos de contenido' | t }}</h2><p>{{ 'Lo que cubren los competidores aceptados y tu sitio no, con la evidencia de cada uno' | t }}</p></div><a class="au-btn au-btn--secondary au-btn--sm" routerLink="/studio/seo-opportunities">{{ 'Todas las oportunidades SEO' | t }}</a></div>
          <form class="au-toolbar advanced-filter-bar" role="search" (ngSubmit)="opportunitySearch.set(opportunitySearchText)">
            <label class="au-search au-flex-1"><app-icon name="search"></app-icon><input class="au-search__input" type="search" name="query" [attr.aria-label]="'Buscar hueco de contenido' | t" [placeholder]="'Buscar hueco…' | t" [(ngModel)]="opportunitySearchText" /></label>
            <select class="au-select" name="status" [attr.aria-label]="'Estado del hueco' | t" [ngModel]="opportunityStatus()" (ngModelChange)="opportunityStatus.set($event)">
              <option value="">{{ 'Todas' | t }}</option><option value="open">{{ 'Abiertas' | t }}</option><option value="monitoring">{{ 'En seguimiento' | t }}</option><option value="dismissed">{{ 'Descartadas' | t }}</option><option value="planned">{{ 'En el plan' | t }}</option>
            </select>
            <button class="au-btn au-btn--ghost au-btn--sm" type="submit">{{ 'Filtrar' | t }}</button>
          </form>
          <app-empty-state *ngIf="loaded() && !shownOpportunities().length" icon="sparkles" [title]="opportunities().length ? 'Ningún hueco coincide' : 'Aún no hay huecos de contenido'" [text]="opportunities().length ? 'Cambia la búsqueda o el estado.' : 'Actualiza la muestra de cobertura para buscar temas que tu sitio aún no cubra.'"></app-empty-state>
          <ul class="advanced-row-list">
            <li *ngFor="let o of shownOpportunities(); trackBy: trackId">
              <div>
                <strong>{{ o.topic }}</strong>
                <p>{{ o.rationale }}</p>
                <div class="cp-actions cp-row-meta"><span class="au-badge au-badge--neutral">{{ kindLabel(o.kind) | t }}</span><span class="au-badge" [ngClass]="o.status === 'planned' ? 'au-badge--success' : 'au-badge--outline'">{{ opportunityLabels[o.status] | t }}</span></div>
                <details class="advanced-more" *ngIf="o.evidence?.length || o.targetUrl">
                  <summary>{{ 'Ver evidencia' | t }}</summary>
                  <ul class="cp-ev" *ngIf="o.evidence?.length"><li *ngFor="let e of o.evidence!.slice(0, 4)"><a [href]="e.url" target="_blank" rel="noopener noreferrer">{{ e.title || e.url }}</a><span *ngIf="e.competitor"> ({{ e.competitor }})</span></li></ul>
                  <p *ngIf="o.targetUrl">{{ 'Página existente:' | t }} <a [href]="o.targetUrl" target="_blank" rel="noopener noreferrer">{{ o.targetUrl }}</a></p>
                </details>
              </div>
              <div class="row-action">
                <ng-container *ngIf="o.planItemId; else opportunityActions"><span class="au-badge au-badge--success">{{ 'Propuesta vinculada' | t }}</span></ng-container>
                <ng-template #opportunityActions>
                  <ng-container *ngIf="canPlan() && (o.status === 'open' || o.status === 'monitoring')">
                    <button class="au-btn au-btn--secondary au-btn--sm" type="button" (click)="toPlan(o, 'new')">{{ 'Añadir al plan' | t }}</button>
                    <button class="au-btn au-btn--ghost au-btn--sm" type="button" *ngIf="o.targetUrl" (click)="toPlan(o, 'update')">{{ 'Mejorar artículo' | t }}</button>
                    <button class="au-btn au-btn--ghost au-btn--sm" type="button" *ngIf="o.status === 'open'" (click)="oppStatus(o, 'monitoring')">{{ 'Vigilar' | t }}</button>
                    <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="oppStatus(o, 'dismissed')">{{ 'Descartar' | t }}</button>
                  </ng-container>
                  <button class="au-btn au-btn--secondary au-btn--sm" type="button" *ngIf="canPlan() && o.status === 'dismissed'" (click)="oppStatus(o, 'open')">{{ 'Reabrir' | t }}</button>
                </ng-template>
              </div>
            </li>
          </ul>
        </section>
      </ng-container>
    </section>
  `,
})
export class CompetitorsPageComponent implements OnDestroy {
  private readonly api = inject(CompetitorsApiService);
  private readonly app = inject(AppContextService);
  private readonly editorial = inject(EditorialContextService);
  private readonly toast = inject(ToastService);

  readonly tab = signal<'shortlist' | 'coverage' | 'opportunities'>('shortlist');
  readonly competitors = signal<Competitor[]>([]);
  readonly coverage = signal<CoverageComparison | null>(null);
  readonly unavailableReason = signal<string | null>(null);
  readonly opportunities = signal<ContentOpportunity[]>([]);
  readonly statusFilter = signal('');
  readonly search = signal('');
  readonly opportunitySearch = signal('');
  readonly opportunityStatus = signal('');
  readonly loaded = signal(false);
  readonly failed = signal('');
  readonly busy = signal<'discover' | 'coverage' | ''>('');
  readonly showAdd = signal(false);
  readonly editId = signal<string | null>(null);
  readonly detailId = signal<string | null>(null);
  readonly coverageTopic = signal<string | null>(null);
  readonly canEdit = computed(() => this.app.can('integrations.manage'));
  readonly canPlan = computed(() => this.app.can('projects.manage'));
  readonly competitorLabels = { suggested: 'Sugerido', accepted: 'Aceptado', rejected: 'Rechazado', paused: 'Pausado', removed: 'Retirado' };
  readonly opportunityLabels = { open: 'Abierta', planned: 'En el plan', dismissed: 'Descartada', monitoring: 'En seguimiento' };
  searchText = '';
  opportunitySearchText = '';

  lastResearch(c: Competitor): string | null {
    return [c.lastCheckedAt, c.keywordsResearchedAt].filter((at): at is string => Boolean(at)).sort().at(-1) ?? null;
  }
  /** Rankings older than their freshness (60 days) are history, not the present. */
  stale(c: Competitor): boolean {
    const at = this.lastResearch(c);
    return at !== null && Date.now() - Date.parse(at) > 60 * 86_400_000;
  }

  overlapLabel(topic: string | { topic: string }): string {
    return typeof topic === 'string' ? topic : topic.topic;
  }

  originLabel(origin: string): string {
    return origin === 'manual' ? 'Añadido manualmente' : origin;
  }


  readonly shown = computed(() => this.competitors().filter((c) => (!this.statusFilter() || c.status === this.statusFilter()) && `${c.name} ${c.domain}`.toLowerCase().includes(this.search().trim().toLowerCase())));
  readonly shownOpportunities = computed(() => this.opportunities().filter((o) => (!this.opportunityStatus() || o.status === this.opportunityStatus()) && `${o.topic} ${o.rationale}`.toLowerCase().includes(this.opportunitySearch().trim().toLowerCase())));
  readonly acceptedCount = computed(() => this.competitors().filter((c) => c.status === 'accepted').length);
  readonly suggestedCount = computed(() => this.competitors().filter((c) => c.status === 'suggested').length);
  readonly improvementCount = computed(() => this.opportunities().filter((o) => o.kind === 'improve_existing').length);
  readonly monitoringCount = computed(() => this.opportunities().filter((o) => o.status === 'monitoring').length);
  readonly plannedCount = computed(() => this.opportunities().filter((o) => Boolean(o.planItemId)).length);
  readonly openOpportunities = computed(() => this.opportunities().filter((o) => o.status === 'open'));
  draft = { url: '', name: '', notes: '' };
  edit = { name: '', feedUrl: '', sitemapUrl: '', notes: '' };

  private siteId: string | null = null;
  private destroyed = false;

  constructor() {
    inject(ActivatedRoute).queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const tab = params.get('tab');
      this.tab.set(tab === 'coverage' || tab === 'opportunities' ? tab : 'shortlist');
      const topic = params.get('topic');
      if (topic !== null) {
        this.opportunitySearchText = topic;
        this.opportunitySearch.set(topic);
      }
    });
    effect(() => {
      const id = this.app.activeSite()?.id ?? null;
      if (id && id !== this.siteId) {
        this.loaded.set(false);
        this.siteId = id;
        this.editorial.update({ area: 'competitors', siteId: id });
        void this.reload();
      }
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.editorial.clear(['area']);
  }

  trackId = (_: number, row: { id: string }) => row.id;
  kindLabel = (kind: string) => KIND_LABEL[kind] ?? kind;

  private message(error: unknown): string {
    return apiErrorMessage(error);
  }

  async reload(): Promise<void> {
    if (!this.siteId) return;
    try {
      const [list, coverage, opportunities] = await Promise.all([firstValueFrom(this.api.list(this.siteId)), firstValueFrom(this.api.coverage(this.siteId)), firstValueFrom(this.api.opportunities(this.siteId))]);
      this.competitors.set(list.items);
      this.unavailableReason.set(list.unavailableReason ?? coverage.unavailableReason ?? null);
      this.coverage.set(coverage);
      this.opportunities.set(opportunities.items);
      this.loaded.set(true);
      this.failed.set('');
    } catch (error) {
      this.failed.set(this.message(error));
    }
  }

  async run(kind: 'discover' | 'coverage'): Promise<void> {
    if (!this.siteId) return;
    this.busy.set(kind);
    try {
      const { operationId } = await firstValueFrom(kind === 'discover' ? this.api.discover(this.siteId) : this.api.refreshCoverage(this.siteId));
      for (let i = 0; i < 120 && !this.destroyed; i++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const op = await firstValueFrom(this.api.operationStatus(operationId));
        if (['completed', 'succeeded', 'done', 'failed', 'cancelled'].includes(op.status)) {
          if (op.status === 'failed') this.toast.error('La operación ha fallado. El detalle está en Trabajos en segundo plano.');
          break;
        }
      }
      await this.reload();
    } catch (error) {
      this.toast.error(this.message(error));
    } finally {
      this.busy.set('');
    }
  }

  async add(): Promise<void> {
    if (!this.siteId) return;
    try {
      await firstValueFrom(this.api.add(this.siteId, { url: this.draft.url.trim(), name: this.draft.name.trim() || undefined, notes: this.draft.notes.trim() || undefined }));
      this.draft = { url: '', name: '', notes: '' };
      this.showAdd.set(false);
      await this.reload();
    } catch (error) {
      this.toast.error(this.message(error));
    }
  }

  async setStatus(c: Competitor, status: Competitor['status']): Promise<void> {
    if (!this.siteId) return;
    try {
      await firstValueFrom(this.api.update(this.siteId, c.id, { status }));
      await this.reload();
    } catch (error) {
      this.toast.error(this.message(error));
    }
  }

  startEdit(c: Competitor): void {
    this.editId.set(this.editId() === c.id ? null : c.id);
    this.edit = { name: c.name, feedUrl: c.feedUrl ?? '', sitemapUrl: c.sitemapUrl ?? '', notes: c.notes ?? '' };
  }

  async saveEdit(c: Competitor): Promise<void> {
    if (!this.siteId) return;
    try {
      await firstValueFrom(this.api.update(this.siteId, c.id, { name: this.edit.name, feedUrl: this.edit.feedUrl.trim() || null, sitemapUrl: this.edit.sitemapUrl.trim() || null, notes: this.edit.notes.trim() || null }));
      this.editId.set(null);
      await this.reload();
    } catch (error) {
      this.toast.error(this.message(error));
    }
  }

  async toPlan(o: ContentOpportunity, mode: 'new' | 'update'): Promise<void> {
    if (!this.siteId) return;
    try {
      const result = await firstValueFrom(this.api.toPlan(this.siteId, o.id, { mode, targetUrl: mode === 'update' ? o.targetUrl ?? undefined : undefined }));
      this.toast.success(result.created ? 'Propuesta añadida al plan.' : 'Ya estaba en el plan.');
      await this.reload();
    } catch (error) {
      this.toast.error(this.message(error));
    }
  }

  async oppStatus(o: ContentOpportunity, status: 'dismissed' | 'monitoring' | 'open'): Promise<void> {
    if (!this.siteId) return;
    try {
      await firstValueFrom(this.api.setOpportunityStatus(this.siteId, o.id, status));
      await this.reload();
    } catch (error) {
      this.toast.error(this.message(error));
    }
  }
}
