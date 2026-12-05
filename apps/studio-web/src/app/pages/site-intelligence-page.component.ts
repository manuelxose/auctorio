import { TPipe } from '../services/studio-i18n.service';
import { CommonModule, registerLocaleData } from '@angular/common';
import localeEs from '@angular/common/locales/es';
import { Component, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StudioApiService } from '../services/studio-api.service';
import { AppContextService } from '../services/app-context.service';
import { ToastService } from '../services/toast.service';
import { AppIconComponent } from '../components/ui/app-icon.component';
import { AppEmptyStateComponent } from '../components/ui/app-empty-state.component';
import { SeoKeywordsComponent } from '../components/seo/seo-keywords.component';
import { SeoOverviewComponent } from '../components/seo/seo-overview.component';
import { SeoPerformanceComponent } from '../components/seo/seo-performance.component';
import { OnboardingTimelineComponent } from '../components/intelligence/onboarding-timeline.component';
import { IntelligenceApiService } from '../services/intelligence-api.service';
import { EditorialContextService } from '../services/editorial-context.service';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { sectionFor } from '../layout/studio-nav';
import type { ClusterCoverage, Provenance, StrategyConfig, StrategyField, StrategyLayers, StrategyPillar, StrategyVersion } from '../models/intelligence.models';
import type { SiteIndexedPageRow, SiteIntelligenceOverview, StudioSite } from '../models/studio.models';

registerLocaleData(localeEs);

const PROFILE_FIELDS: StrategyField[] = ['description', 'primaryAudience', 'markets', 'languages', 'writingStyle', 'preferredFormats', 'searchIntents', 'sourcePolicy'];

const FIELDS: Array<{ key: StrategyField; label: string; kind: 'text' | 'list' }> = [
  { key: 'description', label: 'Descripción del proyecto', kind: 'text' },
  { key: 'primaryAudience', label: 'Audiencia principal', kind: 'text' },
  { key: 'languages', label: 'Idiomas', kind: 'list' },
  { key: 'markets', label: 'Mercados', kind: 'list' },
  { key: 'priorityCategories', label: 'Categorías prioritarias', kind: 'list' },
  { key: 'excludedTopics', label: 'Temas excluidos', kind: 'list' },
  { key: 'writingStyle', label: 'Estilo y tono', kind: 'text' },
  { key: 'preferredFormats', label: 'Formatos preferidos', kind: 'list' },
  { key: 'searchIntents', label: 'Objetivos de búsqueda', kind: 'list' },
  { key: 'seoObjectives', label: 'Objetivos SEO', kind: 'list' },
  { key: 'sourcePolicy', label: 'Política de fuentes', kind: 'text' },
  { key: 'cadenceNotes', label: 'Notas sobre la frecuencia', kind: 'text' },
  { key: 'editorialRestrictions', label: 'Restricciones', kind: 'list' },
  { key: 'internalLinkingRules', label: 'Reglas de enlaces internos', kind: 'list' },
];

const SEO_LABELS: Record<string, { name: string; type: string; action: string }> = {
  missing_meta_description: { name: 'Falta la metadescripción', type: 'Metadatos', action: 'Revisa la descripción de cada página afectada.' },
  missing_h1: { name: 'Falta el encabezado H1', type: 'Estructura', action: 'Comprueba si la plantilla de la página muestra su título principal.' },
  thin_content: { name: 'Contenido de menos de 300 palabras', type: 'Contenido', action: 'Comprueba si cada página cubre su propósito editorial.' },
  no_structured_data: { name: 'Sin datos estructurados JSON-LD', type: 'Marcado', action: 'Revisa si la página necesita datos estructurados.' },
  canonical_differs: { name: 'La canónica apunta a otra URL', type: 'Canonicalización', action: 'Comprueba que la URL de destino es la que quieres consolidar.' },
};

@Component({
  selector: 'app-site-intelligence-page',
  standalone: true,
  imports: [TPipe, CommonModule, FormsModule, RouterLink, AppIconComponent, AppEmptyStateComponent, OnboardingTimelineComponent, SeoOverviewComponent, SeoKeywordsComponent, SeoPerformanceComponent],
  styles: [`.si-share { display: grid; grid-template-columns: 5ch minmax(60px, 1fr); align-items: center; gap: 8px; min-width: 120px; }`],
  template: `
    <section class="au-page advanced-page">
      <header class="au-page__header">
        <div>
          <h1 class="au-page__title">{{ 'Site Intelligence' | t }}</h1>
          <p class="au-page__subtitle">{{ 'Qué sabe Auctorio del sitio, con qué evidencia y cómo influye en sus contenidos.' | t }}</p>
        </div>
        <div class="au-page__actions" *ngIf="!seoTab">
          <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="loading" (click)="load()"><app-icon name="refresh"></app-icon>{{ 'Actualizar datos' | t }}</button>
          <button class="au-btn au-btn--primary au-btn--sm" type="button" *ngIf="canIndex" [disabled]="busy" (click)="indexSite()"><app-icon name="scan"></app-icon>{{ (busy ? 'Leyendo el sitio…' : 'Leer el sitio') | t }}</button>
        </div>
      </header>
      <div class="au-banner au-banner--error" *ngIf="loadError && !seoTab" role="alert">
        <app-icon name="warning"></app-icon>
        <span class="au-banner__text">{{ loadError }}</span>
        <button class="au-banner__action" type="button" (click)="load()">{{ 'Reintentar' | t }}</button>
      </div>

      <div class="au-banner au-banner--warning au-mb-3" *ngIf="!seoTab && overview?.profile?.warnings?.length">
        <app-icon name="warning"></app-icon>
        <span class="au-banner__text">{{ overview?.profile?.warnings?.join(' · ') }}</span>
      </div>

      <ng-container *ngIf="seoTab">
        <app-seo-overview *ngIf="tab === 'overview'" />
        <app-seo-keywords *ngIf="tab === 'keywords'" />
        <app-seo-performance *ngIf="tab === 'performance'" />
      </ng-container>

      <ng-container *ngIf="tab === 'seo'">
        <p class="advanced-note"><app-icon name="info"></app-icon><span>{{ 'Problemas encontrados en las páginas que Auctorio ha leído. Los resultados en Google están en Rendimiento, y el SEO de cada artículo se corrige en su editor.' | t }}</span></p>
        <dl class="advanced-kpis" [attr.aria-label]="'Métricas SEO' | t">
          <div class="au-stat" [class.advanced-stat--warning]="seoHighCount > 0"><dt class="au-stat__label">{{ 'Señales de alcance alto' | t }}</dt><dd class="au-stat__value">{{ seoHighCount }}</dd><dd class="au-stat__note">{{ 'Al menos la mitad de la muestra' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Señales abiertas' | t }}</dt><dd class="au-stat__value">{{ seoOpenCount }}</dd><dd class="au-stat__note">{{ 'Agrupadas por causa' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Páginas inventariadas' | t }}</dt><dd class="au-stat__value">{{ (overview?.totalPages ?? 0) | number }}</dd><dd class="au-stat__note">{{ 'Inventario del sitio' | t }}</dd></div>
        </dl>
        <section class="au-panel au-panel--padded" aria-labelledby="si-seo">
          <div class="advanced-card-header advanced-card-header--row">
            <div><h2 class="au-panel__title" id="si-seo">{{ 'Salud SEO y mejoras' | t }}</h2><p>{{ 'Cada señal agrupa las páginas afectadas por la misma causa' | t }}</p></div>
            <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="loading" (click)="load()"><app-icon name="refresh"></app-icon>{{ 'Comprobar señales' | t }}</button>
          </div>
          <form class="au-toolbar advanced-filter-bar" role="search" (ngSubmit)="seoQuery = seoSearch">
            <label class="au-search au-flex-1"><app-icon name="search"></app-icon><input class="au-search__input" type="search" name="seoSearch" [attr.aria-label]="'Buscar señal SEO' | t" [placeholder]="'Buscar señal SEO…' | t" [(ngModel)]="seoSearch" /></label>
            <select class="au-select" name="seoImpact" [attr.aria-label]="'Alcance en la muestra' | t" [(ngModel)]="seoImpact">
              <option value="">{{ 'Todos los alcances' | t }}</option><option value="Alto">{{ 'Alto' | t }}</option><option value="Medio">{{ 'Medio' | t }}</option><option value="Bajo">{{ 'Bajo' | t }}</option>
            </select>
            <button class="au-btn au-btn--ghost au-btn--sm" type="submit">{{ 'Filtrar' | t }}</button>
          </form>
          <div class="au-panel au-table-wrap au-table-wrap--scrollable" role="region" [attr.aria-label]="'Señales SEO del sitio' | t" tabindex="0" *ngIf="filteredSeoSignals.length; else noSeo">
            <table class="au-table au-table--hover au-table--keep-columns">
              <thead><tr><th scope="col">{{ 'Señal' | t }}</th><th scope="col">{{ 'Tipo' | t }}</th><th scope="col" class="au-num">{{ 'Páginas afectadas' | t }}</th><th scope="col">{{ 'Alcance' | t }}</th><th scope="col" class="au-table__actions"><span class="au-visually-hidden">{{ 'Acción' | t }}</span></th></tr></thead>
              <tbody>
                <ng-container *ngFor="let signal of filteredSeoSignals; trackBy: seoSignalKey">
                  <tr>
                    <td><strong>{{ signal.name | t }}</strong></td><td>{{ signal.type | t }}</td><td class="au-num">{{ signal.count }} / {{ signal.of }}</td>
                    <td><span class="au-badge" [ngClass]="signal.reach === 'Alto' ? 'au-badge--danger' : signal.reach === 'Medio' ? 'au-badge--warning' : 'au-badge--neutral'">{{ signal.reach | t }}</span></td>
                    <td class="au-table__actions"><button class="au-btn au-btn--ghost au-btn--sm" type="button" [attr.aria-expanded]="openSeoSignal === signal.id" (click)="openSeoSignal = openSeoSignal === signal.id ? null : signal.id">{{ (openSeoSignal === signal.id ? 'Cerrar' : 'Inspeccionar') | t }}</button></td>
                  </tr>
                  <tr class="advanced-detail-row" *ngIf="openSeoSignal === signal.id"><td colspan="5"><p>{{ signal.action | t }}</p><ul *ngIf="signal.samples.length"><li *ngFor="let url of signal.samples"><a [href]="url" target="_blank" rel="noopener">{{ url }}</a></li></ul></td></tr>
                </ng-container>
              </tbody>
            </table>
          </div>
          <ng-template #noSeo><p class="au-muted">{{ (overview?.seoSignals?.[0]?.of ? 'Ninguna señal coincide con los filtros.' : 'Lee el sitio para obtener señales SEO.') | t }}</p></ng-template>
        </section>
      </ng-container>

      <div class="advanced-split" *ngIf="tab === 'profile' && (overview || draft)">
        <div class="advanced-stack">
          <section class="au-panel au-panel--padded" *ngIf="overview as data" aria-labelledby="site-profile-identity">
            <div class="advanced-card-header"><h2 class="au-panel__title" id="site-profile-identity">{{ 'Identidad detectada' | t }}</h2><p>{{ 'Lo que el último análisis dedujo de tus páginas. Solo lectura' | t }}</p></div>
            <ng-container *ngIf="data.profile as p; else missingIdentity">
              <p class="advanced-summary"><strong>{{ data.site.name }}</strong> · {{ p.brandSummary || ('Aún no hay un resumen del sitio.' | t) }}</p>
              <dl class="au-kv">
                <dt>{{ 'Páginas inventariadas' | t }}</dt><dd class="au-num">{{ data.totalPages | number }}</dd>
                <dt>{{ 'Confianza de perfil' | t }}</dt><dd class="au-num">{{ p.confidence !== null ? (p.confidence * 100 | number:'1.0-0') + ' %' : '—' }}</dd>
                <dt>{{ 'Última lectura' | t }}</dt><dd>{{ (p.indexedAt || data.lastRun | date:'d MMM y':undefined:'es') || '—' }}</dd>
                <dt>{{ 'Público detectado' | t }}</dt><dd>{{ p.detectedAudience || '—' }}</dd>
                <dt>{{ 'Idioma principal' | t }}</dt><dd>{{ p.detectedLanguage || '—' }}</dd>
                <dt>{{ 'Temas principales' | t }}</dt><dd>{{ p.mainTopics.join(', ') || '—' }}</dd>
              </dl>
              <details class="advanced-more">
                <summary>{{ 'Más datos detectados' | t }}</summary>
                <dl class="au-kv">
                  <dt>{{ 'Tono' | t }}</dt><dd>{{ p.editorialTone || '—' }}</dd>
                  <dt>{{ 'Tipo de sitio' | t }}</dt><dd>{{ p.detectedSiteType || '—' }}</dd>
                  <dt>{{ 'Longitud habitual' | t }}</dt><dd>{{ p.commonArticleLength ? p.commonArticleLength + ' palabras' : '—' }}</dd>
                  <ng-container *ngFor="let group of topicGroups"><dt>{{ group.label | t }}</dt><dd>{{ group.items.join(', ') }}</dd></ng-container>
                </dl>
                <div class="advanced-actions"><button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="busy" (click)="crawlChanged()">{{ 'Leer cambios' | t }}</button></div>
              </details>
            </ng-container>
            <ng-template #missingIdentity>
              <p class="au-muted">{{ 'Lee el sitio para obtener un perfil a partir de sus páginas.' | t }}</p>
              <div class="advanced-actions"><button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="busy" (click)="crawlChanged()">{{ 'Leer cambios' | t }}</button></div>
            </ng-template>
          </section>

          <section class="au-panel au-panel--padded" *ngIf="overview as data" aria-labelledby="site-profile-evidence">
            <div class="advanced-card-header advanced-card-header--row">
              <div><h2 class="au-panel__title" id="site-profile-evidence">{{ 'En qué se basa' | t }}</h2><p>{{ 'Evidencia del último análisis' | t }}</p></div>
              <a class="au-btn au-btn--ghost au-btn--sm" routerLink="." [queryParams]="{ tab: 'crawl' }">{{ 'Ver páginas' | t }}</a>
            </div>
            <dl class="au-kv">
              <dt>{{ 'Páginas analizadas' | t }}</dt><dd class="au-num">{{ data.extractedPages | number }} / {{ data.totalPages | number }}</dd>
              <dt>{{ 'Sitemaps leídos' | t }}</dt><dd class="au-num">{{ healthySitemaps }} / {{ data.sitemaps.length }}</dd>
              <dt>{{ 'Grupos temáticos' | t }}</dt><dd class="au-num">{{ data.profile?.topicClusters?.length ?? 0 }}</dd>
              <dt>{{ 'Indexación en Google' | t }}</dt><dd>{{ 'Sin datos verificados' | t }}</dd>
              <dt>{{ 'Revisado por una persona' | t }}</dt><dd>{{ (layers?.approved ? 'Sí' : 'Pendiente') | t }}</dd>
            </dl>
          </section>

          <section class="au-panel au-panel--padded" *ngIf="draft" aria-labelledby="site-profile-strategy">
            <div class="advanced-card-header advanced-card-header--row">
              <div><h2 class="au-panel__title" id="site-profile-strategy">{{ 'Estrategia editorial' | t }}</h2><p>{{ 'Lo que guía la planificación y la redacción. Guardar crea una versión nueva y no toca lo detectado' | t }}</p></div>
              <span class="au-badge" [ngClass]="layers?.approved ? 'au-badge--success' : 'au-badge--warning'">{{ layers?.approved ? ('Versión' | t) + ' ' + layers?.approved?.version : ('Pendiente de aprobación' | t) }}</span>
            </div>
            <form (ngSubmit)="save()">
              <div class="au-field-grid">
                <label class="au-field" *ngFor="let field of profileFields">
                  <span class="au-field__label">{{ field.label | t }}</span>
                  <input class="au-input" type="text" [name]="field.key" [ngModel]="field.kind === 'list' ? csv(draft[field.key]) : draft[field.key] ?? ''" (ngModelChange)="field.kind === 'list' ? setList(field.key, $event) : setText(field.key, $event)" />
                </label>
                <label class="au-field au-field--wide">
                  <span class="au-field__label">{{ 'Restricciones editoriales' | t }}</span>
                  <textarea class="au-textarea" rows="2" name="editorialRestrictions" [ngModel]="csv(draft.editorialRestrictions)" (ngModelChange)="setList('editorialRestrictions', $event)"></textarea>
                </label>
              </div>
              <details class="advanced-more">
                <summary>{{ 'Más ajustes de estrategia' | t }}</summary>
                <div class="au-field-grid">
                  <label class="au-field" *ngFor="let field of additionalFields">
                    <span class="au-field__label">{{ field.label | t }} <span class="au-muted">· {{ sourceLabel(field.key) | t }}</span></span>
                    <textarea class="au-textarea" [name]="field.key" rows="2" [ngModel]="field.kind === 'list' ? csv(draft[field.key]) : draft[field.key] ?? ''" (ngModelChange)="field.kind === 'list' ? setList(field.key, $event) : setText(field.key, $event)"></textarea>
                  </label>
                  <label class="au-field"><span class="au-field__label">{{ 'Nota de versión' | t }}</span><input class="au-input" type="text" name="note" [(ngModel)]="note" /></label>
                </div>
                <div class="advanced-actions"><button class="au-btn au-btn--ghost au-btn--sm" type="button" [disabled]="saving" (click)="regenerate()">{{ 'Actualizar sugerencias' | t }}</button></div>
              </details>
              <div class="advanced-actions">
                <button class="au-btn au-btn--primary" type="submit" [disabled]="saving"><app-icon name="check"></app-icon>{{ (saving ? 'Guardando…' : 'Guardar nueva versión') | t }}</button>
                <button class="au-btn au-btn--ghost" type="button" [disabled]="saving" (click)="resetDraft()">{{ 'Deshacer cambios' | t }}</button>
              </div>
              <p class="au-error" role="alert" *ngIf="strategyError">{{ strategyError }}</p>
            </form>
          </section>
        </div>

        <aside class="advanced-stack" [attr.aria-label]="'Historial y evidencia del sitio' | t">
          <section class="au-panel au-panel--padded" *ngIf="selectedSiteId" aria-labelledby="site-profile-history">
            <div class="advanced-card-header"><h2 class="au-panel__title" id="site-profile-history">{{ 'Versiones de la estrategia' | t }}</h2><p>{{ 'Puedes volver a cualquiera' | t }}</p></div>
            <p class="au-muted" *ngIf="versionsLoading">{{ 'Cargando versiones…' | t }}</p>
            <p class="au-muted" *ngIf="!versionsLoading && !versionsError && !versions.length">{{ 'Aún no hay versiones guardadas.' | t }}</p>
            <p class="au-error" role="alert" *ngIf="versionsError">{{ versionsError }}</p>
            <ul class="advanced-row-list" *ngIf="versions.length">
              <li *ngFor="let version of versions">
                <div>
                  <strong>{{ 'Versión' | t }} {{ version.version }}</strong> <span class="au-muted">· {{ version.createdAt | date:'d MMM y':undefined:'es' }}</span>
                  <p *ngIf="version.note || version.restoredFromVersion">{{ version.note }}<span *ngIf="version.restoredFromVersion"> · {{ 'Restaurada desde' | t }} v{{ version.restoredFromVersion }}</span></p>
                </div>
                <button class="au-btn au-btn--ghost au-btn--sm" type="button" [disabled]="saving" (click)="restore(version.version)">{{ 'Restaurar' | t }}</button>
              </li>
            </ul>
          </section>

          <section class="au-panel au-panel--padded" aria-labelledby="site-profile-related">
            <div class="advanced-card-header"><h2 class="au-panel__title" id="site-profile-related">{{ 'Se ajusta en otro sitio' | t }}</h2><p>{{ 'También influye en lo que se escribe' | t }}</p></div>
            <dl class="au-kv">
              <dt>{{ 'Voz y longitud' | t }}</dt><dd><a routerLink="/studio/settings/writing">{{ 'Ajustes de escritura' | t }}</a></dd>
              <dt>{{ 'Frecuencia y modos' | t }}</dt><dd><a routerLink="/studio/automation">{{ 'Modo y ritmo' | t }}</a></dd>
              <dt>{{ 'Fuentes individuales' | t }}</dt><dd><a routerLink="/studio/sources">{{ 'Fuentes' | t }}</a></dd>
            </dl>
          </section>
        </aside>
      </div>

      <div class="advanced-stack" *ngIf="tab === 'pillars'">
        <dl class="advanced-kpis" [attr.aria-label]="'Métricas de pilares' | t">
          <div class="au-stat"><dt class="au-stat__label">{{ 'Pilares activos' | t }}</dt><dd class="au-stat__value">{{ activePillarCount }}</dd><dd class="au-stat__note">{{ 'Guían el plan editorial' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Páginas asignadas' | t }}</dt><dd class="au-stat__value">{{ pillarPageTotal | number }}</dd><dd class="au-stat__note">{{ 'Suma por pilares' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Brechas detectadas' | t }}</dt><dd class="au-stat__value">{{ overview?.opportunities?.length ?? 0 }}</dd><dd class="au-stat__note">{{ 'Requieren validación humana' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Última estrategia' | t }}</dt><dd class="au-stat__value">{{ layers?.approved ? 'v' + layers?.approved?.version : '—' }}</dd><dd class="au-stat__note">{{ 'Versionada y editable' | t }}</dd></div>
        </dl>
        <section class="au-panel au-panel--padded" *ngIf="draft as strategy" aria-labelledby="si-pillars">
          <div class="advanced-card-header advanced-card-header--row">
            <div><h2 class="au-panel__title" id="si-pillars">{{ 'Pilares de contenido' | t }}</h2><p>{{ 'Temas e intención editorial que guían el plan. Los cambios se aplican al guardar' | t }}</p></div>
            <button class="au-btn au-btn--secondary au-btn--sm" type="button" (click)="addPillar()"><app-icon name="plus"></app-icon>{{ 'Añadir pilar' | t }}</button>
          </div>
          <div class="au-panel au-table-wrap au-table-wrap--scrollable" role="region" [attr.aria-label]="'Pilares de contenido' | t" tabindex="0" *ngIf="strategy.pillars.length; else noPillars">
            <table class="au-table au-table--keep-columns">
              <thead><tr><th scope="col">{{ 'Pilar' | t }}</th><th scope="col">{{ 'Cuota del plan' | t }}</th><th scope="col" class="au-num">{{ 'Páginas' | t }}</th><th scope="col" class="au-num">{{ 'Brechas' | t }}</th><th scope="col">{{ 'Estado' | t }}</th><th scope="col" class="au-table__actions"><span class="au-visually-hidden">{{ 'Acciones' | t }}</span></th></tr></thead>
              <tbody>
                <ng-container *ngFor="let p of strategy.pillars; let i = index">
                  <tr [class.is-selected]="editingPillar === p">
                    <td>
                      <strong>{{ p.name || ('Nuevo pilar' | t) }}</strong>
                      <span class="au-cell-title__meta" *ngIf="p.description">{{ p.description }}</span>
                      <span class="au-cell-title__meta" *ngIf="p.subtopics.length || p.keywords.length">{{ (p.subtopics.length ? p.subtopics : p.keywords).slice(0, 6).join(' · ') }}</span>
                    </td>
                    <td><div class="si-share"><span class="au-num">{{ p.included ? share(p) : 0 }} %</span><div class="au-progress" role="meter" [attr.aria-label]="'Cuota del plan' | t" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="p.included ? share(p) : 0"><span class="au-progress__bar" [style.width.%]="p.included ? share(p) : 0"></span></div></div></td>
                    <td class="au-num">{{ pillarPages(p) }}</td>
                    <td class="au-num">{{ pillarGaps(p) }}</td>
                    <td><span class="au-badge" [ngClass]="p.included ? 'au-badge--success' : 'au-badge--neutral'">{{ (p.included ? 'En el plan' : 'Excluido') | t }}</span></td>
                    <td class="au-table__actions">
                      <button class="au-btn au-btn--ghost au-btn--sm" type="button" [attr.aria-expanded]="editingPillar === p" (click)="editingPillar = editingPillar === p ? null : p">{{ 'Editar' | t }}</button>
                      <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="investigate(p)" [disabled]="!p.clusterSlug">{{ 'Cobertura' | t }}</button>
                    </td>
                  </tr>
                  <tr class="advanced-detail-row" *ngIf="editingPillar === p">
                    <td colspan="6">
                      <div class="au-field-grid">
                        <label class="au-field"><span class="au-field__label">{{ 'Nombre' | t }}</span><input class="au-input" type="text" [(ngModel)]="p.name" /></label>
                        <label class="au-field"><span class="au-field__label">{{ 'Peso en el plan' | t }}</span><input class="au-input" type="number" min="0" max="10" step="0.1" [(ngModel)]="p.weight" [disabled]="!p.included" /></label>
                        <label class="au-field"><span class="au-field__label">{{ 'Descripción' | t }}</span><textarea class="au-textarea" rows="2" [(ngModel)]="p.description"></textarea></label>
                        <label class="au-field"><span class="au-field__label">{{ 'Subtemas separados por comas' | t }}</span><textarea class="au-textarea" rows="2" [ngModel]="csv(p.subtopics)" (ngModelChange)="p.subtopics = split($event)"></textarea></label>
                      </div>
                      <div class="advanced-actions">
                        <button class="au-btn au-btn--secondary au-btn--sm" type="button" (click)="p.included = !p.included">{{ (p.included ? 'Excluir del plan' : 'Incluir en el plan') | t }}</button>
                        <a class="au-btn au-btn--ghost au-btn--sm" routerLink="/studio/plan" [queryParams]="{ pillar: p.name }">{{ 'Generar propuestas' | t }}</a>
                        <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="removePillar(i)">{{ 'Eliminar pilar' | t }}</button>
                        <span class="au-muted">{{ pillarLabel(i) | t }}</span>
                      </div>
                    </td>
                  </tr>
                  <tr class="advanced-detail-row" *ngIf="coverage && coverageFor === p.clusterSlug">
                    <td colspan="6">
                      <p><strong>{{ coverage.cluster.pagesCount }} {{ 'páginas del sitio' | t }}</strong></p>
                      <ul><li *ngFor="let c of coverage.coverage">{{ c.subtopic }}: {{ c.pagesCovering }} {{ 'páginas' | t }}</li></ul>
                      <p *ngIf="coverage.gaps.length">{{ 'Brechas' | t }}: {{ coverage.gaps.join(', ') }}</p>
                      <p *ngIf="!coverage.gaps.length && coverage.coverage.length">{{ 'No se encontraron brechas en los subtemas.' | t }}</p>
                      <ul><li *ngFor="let pg of coverage.pages.slice(0, 8)"><a [href]="pg.url" target="_blank" rel="noopener">{{ pg.title || pg.url }}</a></li></ul>
                    </td>
                  </tr>
                </ng-container>
              </tbody>
            </table>
          </div>
          <ng-template #noPillars><p class="au-muted">{{ 'Lee el sitio para detectar temas o añade un pilar.' | t }}</p></ng-template>
          <details class="advanced-more" *ngIf="unlinkedClusters.length">
            <summary>{{ 'Otros temas detectados' | t }}</summary>
            <div class="advanced-actions"><button class="au-btn au-btn--ghost au-btn--sm" type="button" *ngFor="let c of unlinkedClusters" (click)="addPillar(c.name, c.slug, c.keywords)"><app-icon name="plus"></app-icon>{{ c.name }}</button></div>
          </details>
          <div class="advanced-actions">
            <button class="au-btn au-btn--primary" type="button" [disabled]="saving" (click)="save()">{{ (saving ? 'Guardando…' : 'Guardar nueva versión') | t }}</button>
            <button class="au-btn au-btn--ghost" type="button" [disabled]="saving" (click)="resetDraft()">{{ 'Deshacer cambios' | t }}</button>
          </div>
          <p class="au-error" *ngIf="strategyError" role="alert">{{ strategyError }}</p>
        </section>
        <section class="au-panel au-panel--padded" aria-labelledby="si-gaps">
          <div class="advanced-card-header"><h2 class="au-panel__title" id="si-gaps">{{ 'Brechas que merecen investigación' | t }}</h2><p>{{ 'Subtemas de tus pilares que el sitio aún no cubre' | t }}</p></div>
          <ul class="advanced-row-list" *ngIf="overview?.opportunities?.length; else noGaps">
            <li *ngFor="let gap of overview?.opportunities">
              <div><strong>{{ gap.subtopic }}</strong><p>{{ gap.pillar }} · {{ gap.pagesRead }} {{ 'páginas analizadas' | t }} · {{ 'Confianza' | t }} {{ confidenceLabels[gap.confidence] | t }}</p></div>
              <a class="au-btn au-btn--secondary au-btn--sm" routerLink="/studio/plan" [queryParams]="{ pillar: gap.pillar }">{{ 'Enviar al plan' | t }}</a>
            </li>
          </ul>
          <ng-template #noGaps><p class="au-muted">{{ (overview?.opportunitiesBasis === 'detected-keywords' ? 'Añade subtemas a los pilares para poder detectar brechas.' : 'No se encontraron brechas en las páginas analizadas.') | t }}</p></ng-template>
        </section>
      </div>

      <ng-container *ngIf="tab === 'crawl' && overview as data">
        <p class="advanced-note"><app-icon name="info"></app-icon><span>{{ 'El rastreo descubre y analiza páginas.' | t }} {{ 'La indexación en Google se consulta en Search Console.' | t }}</span></p>
        <dl class="advanced-kpis" [attr.aria-label]="'Métricas de rastreo' | t">
          <div class="au-stat"><dt class="au-stat__label">{{ 'Páginas descubiertas' | t }}</dt><dd class="au-stat__value">{{ data.totalPages | number }}</dd><dd class="au-stat__note">{{ 'Inventario del sitio' | t }}</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Páginas analizadas' | t }}</dt><dd class="au-stat__value">{{ data.extractedPages | number }}</dd><dd class="au-stat__note">{{ 'Extracción propia' | t }}</dd></div>
          <div class="au-stat" [class.advanced-stat--warning]="failedPages(data) > 0"><dt class="au-stat__label">{{ 'Fallos de lectura' | t }}</dt><dd class="au-stat__value">{{ failedPages(data) }}</dd><dd class="au-stat__note">@if (failedPages(data) > 0) { <a routerLink="/studio/activity" [queryParams]="{ tab: 'failed' }">{{ 'Ver la causa' | t }}</a> } @else { {{ 'Sin fallos' | t }} }</dd></div>
          <div class="au-stat"><dt class="au-stat__label">{{ 'Sitemaps' | t }}</dt><dd class="au-stat__value">{{ data.sitemaps.length }}</dd><dd class="au-stat__note">{{ healthySitemaps }} {{ 'leídos' | t }}</dd></div>
        </dl>
        <div class="advanced-split">
          <div class="advanced-stack">
            <section class="au-panel au-panel--padded" aria-labelledby="si-pages">
              <div class="advanced-card-header"><h2 class="au-panel__title" id="si-pages">{{ 'Inventario de páginas' | t }}</h2><p>{{ 'Busca una página o filtra por estado de lectura' | t }}</p></div>
              <form class="au-toolbar advanced-filter-bar" role="search" (ngSubmit)="applyPageFilters()">
                <label class="au-search au-flex-1"><app-icon name="search"></app-icon><input class="au-search__input" type="search" name="pageQuery" [placeholder]="'Buscar URL o título…' | t" [attr.aria-label]="'Buscar URL o título' | t" [(ngModel)]="pageQuery" /></label>
                <select class="au-select" name="pageCrawlState" [attr.aria-label]="'Estado de extracción' | t" [(ngModel)]="pageCrawlState" (ngModelChange)="applyPageFilters()">
                  <option value="">{{ 'Todos los estados' | t }}</option><option value="extracted">{{ 'Analizada' | t }}</option><option value="failed">{{ 'Fallida' | t }}</option><option value="stale">{{ 'Desactualizada' | t }}</option>
                  <option value="discovered">{{ 'Descubierta' | t }}</option><option value="skipped">{{ 'Omitida' | t }}</option>
                </select>
                <button class="au-btn au-btn--ghost au-btn--sm" type="submit">{{ 'Filtrar' | t }}</button>
              </form>
              <div class="au-panel au-table-wrap au-table-wrap--scrollable" role="region" [attr.aria-label]="'Páginas del inventario' | t" tabindex="0" *ngIf="pages.length; else noPages">
                <table class="au-table au-table--hover au-table--keep-columns">
                  <thead><tr><th scope="col">{{ 'URL / título' | t }}</th><th scope="col">{{ 'Tipo' | t }}</th><th scope="col" class="au-num">{{ 'Palabras' | t }}</th><th scope="col">{{ 'Estado' | t }}</th><th scope="col" class="au-table__actions"><span class="au-visually-hidden">{{ 'Acción' | t }}</span></th></tr></thead>
                  <tbody>
                    <ng-container *ngFor="let item of pages">
                      <tr>
                        <td><strong>{{ item.title || ('Sin título' | t) }}</strong><span class="au-cell-title__meta">{{ item.url }}</span></td>
                        <td>{{ item.contentType || '—' }}</td><td class="au-num">{{ item.wordCount ?? '—' }}</td>
                        <td><span class="au-badge" [ngClass]="item.crawlState === 'extracted' ? 'au-badge--success' : item.crawlState === 'failed' ? 'au-badge--danger' : item.crawlState === 'stale' ? 'au-badge--warning' : 'au-badge--neutral'">{{ (crawlStateLabels[item.crawlState] || item.crawlState) | t }}</span></td>
                        <td class="au-table__actions"><button class="au-btn au-btn--ghost au-btn--sm" type="button" [attr.aria-expanded]="openPageId === item.id" (click)="openPageId = openPageId === item.id ? null : item.id">{{ (openPageId === item.id ? 'Cerrar' : 'Ver') | t }}</button></td>
                      </tr>
                      <tr class="advanced-detail-row" *ngIf="openPageId === item.id"><td colspan="5">
                        <p>{{ 'Último intento de rastreo' | t }} · {{ (item.lastIndexedAt | date:'d MMM y, HH:mm':undefined:'es') || ('Sin registro' | t) }}</p>
                        <p *ngIf="item.modifiedAt">{{ 'Última modificación' | t }} · {{ item.modifiedAt | date:'d MMM y, HH:mm':undefined:'es' }}</p>
                        <a [href]="item.url" target="_blank" rel="noopener">{{ item.url }}</a>
                      </td></tr>
                    </ng-container>
                  </tbody>
                </table>
              </div>
              <ng-template #noPages><p class="au-muted">{{ (pagesLoading ? 'Cargando inventario…' : 'Ninguna página coincide con los filtros.') | t }}</p></ng-template>
              <p class="au-error" role="alert" *ngIf="pagesError">{{ pagesError }}</p>
              <div class="advanced-actions" *ngIf="pagesTotal > 25">
                <button class="au-btn au-btn--ghost au-btn--sm" type="button" [disabled]="page <= 1 || pagesLoading" (click)="goPage(page - 1)">{{ 'Anterior' | t }}</button>
                <span class="au-muted au-num">{{ 'Página' | t }} {{ page }}</span>
                <button class="au-btn au-btn--ghost au-btn--sm" type="button" [disabled]="page * 25 >= pagesTotal || pagesLoading" (click)="goPage(page + 1)">{{ 'Siguiente' | t }}</button>
              </div>
            </section>

            <section class="au-panel au-panel--padded" aria-labelledby="si-sitemaps">
              <div class="advanced-card-header advanced-card-header--row">
                <div><h2 class="au-panel__title" id="si-sitemaps">{{ 'Sitemaps encontrados' | t }}</h2><p>{{ 'De aquí salen las páginas del inventario' | t }}</p></div>
                <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="busy" (click)="crawlChanged()"><app-icon name="refresh"></app-icon>{{ 'Leer cambios' | t }}</button>
              </div>
              <div class="au-panel au-table-wrap au-table-wrap--scrollable" role="region" [attr.aria-label]="'Sitemaps encontrados' | t" tabindex="0" *ngIf="data.sitemaps.length; else noSitemaps">
                <table class="au-table au-table--keep-columns">
                  <thead><tr><th scope="col">{{ 'Sitemap' | t }}</th><th scope="col">{{ 'Tipo' | t }}</th><th scope="col" class="au-num">{{ 'URLs' | t }}</th><th scope="col">{{ 'Estado' | t }}</th></tr></thead>
                  <tbody><tr *ngFor="let sitemap of data.sitemaps">
                    <td><strong>{{ sitemap.url }}</strong><span class="au-cell-title__meta" *ngIf="sitemap.lastFetchedAt">{{ sitemap.lastFetchedAt | date:'d MMM, HH:mm':undefined:'es' }}</span></td>
                    <td>{{ sitemap.kind === 'index' ? ('Índice' | t) : sitemap.kind }}</td><td class="au-num">{{ sitemap.urlCount ?? '—' }}</td>
                    <td><span class="au-badge" [ngClass]="sitemap.status === 'fetched' ? 'au-badge--success' : 'au-badge--warning'">{{ sitemap.status === 'fetched' ? ('Correcto' | t) : sitemap.status === 'failed' || sitemap.status === 'blocked' ? ('Revisión' | t) : sitemap.status }}</span><span class="au-cell-title__meta" *ngIf="sitemap.error">{{ sitemap.error }}</span></td>
                  </tr></tbody>
                </table>
              </div>
              <ng-template #noSitemaps><p class="au-muted">{{ 'Aún no se han encontrado sitemaps.' | t }}</p></ng-template>
            </section>
          </div>
          <aside class="advanced-stack" [attr.aria-label]="'Ejecución y errores de rastreo' | t">
            <section class="au-panel au-panel--padded" aria-labelledby="si-setup">
              <div class="advanced-card-header advanced-card-header--row">
                <div><h2 class="au-panel__title" id="si-setup">{{ 'Última ejecución de setup' | t }}</h2><p>{{ 'El proceso inicial configura la evidencia editorial' | t }}</p></div>
                <a class="au-btn au-btn--ghost au-btn--sm" routerLink="/studio/activity">{{ 'Ver trabajos' | t }}</a>
              </div>
              <app-onboarding-timeline *ngIf="selectedSiteId" [siteId]="selectedSiteId" [allowStart]="true" [embedded]="true"></app-onboarding-timeline>
            </section>
            <section class="au-panel au-panel--padded" *ngIf="data.evidence as evidence" aria-labelledby="si-coverage">
              <div class="advanced-card-header"><h2 class="au-panel__title" id="si-coverage">{{ 'Cobertura por sección' | t }}</h2><p>{{ evidence.fetched }} {{ 'consultadas' | t }} · {{ evidence.skipped }} {{ 'omitidas' | t }}</p></div>
              <table class="au-table au-table--keep-columns" style="min-width: 0">
                <thead><tr><th scope="col">{{ 'Sección' | t }}</th><th scope="col" class="au-num">{{ 'Analizadas' | t }}</th><th scope="col" class="au-num">{{ 'Descubiertas' | t }}</th></tr></thead>
                <tbody><tr *ngFor="let section of evidence.sections"><td>/{{ section.family === '/' ? '' : section.family }}</td><td class="au-num">{{ section.extracted }}</td><td class="au-num">{{ section.discovered }}</td></tr></tbody>
              </table>
            </section>
          </aside>
        </div>
      </ng-container>

      <app-empty-state
        *ngIf="!seoTab && !loading && !overview && !loadError"
        icon="scan"
        [title]="'Aún no se conoce este sitio' | t"
        text="Lee el sitio para recorrer sus sitemaps, entender su contenido y crear su perfil."
      ></app-empty-state>
    </section>
  `,
})
export class SiteIntelligencePageComponent implements OnInit {
  private readonly api = inject(StudioApiService);
  private readonly appContext = inject(AppContextService);
  private readonly toast = inject(ToastService);
  private readonly intel = inject(IntelligenceApiService);
  private readonly editorialContext = inject(EditorialContextService);
  readonly profileFields = PROFILE_FIELDS.map((key) => FIELDS.find((field) => field.key === key)!);
  readonly additionalFields = FIELDS.filter((field) => !PROFILE_FIELDS.includes(field.key) && field.key !== 'editorialRestrictions');
  // ?tab= picks the section (sidebar sub-items); old tab ids still deep-link to the section that absorbed them.
  tab = 'overview';
  /** Sections that load their own data. */
  get seoTab(): boolean {
    return ['overview', 'keywords', 'performance'].includes(this.tab);
  }
  get canIndex(): boolean {
    return this.appContext.can('integrations.manage') || this.appContext.can('projects.manage');
  }
  private readonly router = inject(Router);
  private readonly tabSub = inject(ActivatedRoute, { optional: true })?.queryParamMap.subscribe((query) => {
    const legacy: Record<string, string> = { onboarding: 'crawl', health: 'crawl', inventory: 'crawl', coverage: 'crawl', opportunities: 'pillars' };
    const renamed = legacy[query.get('tab') ?? ''];
    // Rewrite the URL so the sidebar highlights the same section.
    if (renamed) void this.router.navigate([], { queryParams: { tab: renamed }, queryParamsHandling: 'merge', replaceUrl: true });
    this.tab = sectionFor('/studio/site-intelligence', renamed ?? query.get('tab'));
  });
  layers: StrategyLayers | null = null;
  draft: StrategyConfig | null = null;
  versions: StrategyVersion[] = [];
  versionsLoading = false;
  versionsError = '';
  note = '';
  saving = false;
  strategyError = '';
  coverage: ClusterCoverage | null = null;
  coverageFor: string | null = null;
  editingPillar: StrategyPillar | null = null;
  readonly confidenceLabels = { low: 'baja', medium: 'media', high: 'alta' };

  get activePillarCount(): number {
    return this.draft?.pillars.filter((pillar) => pillar.included).length ?? 0;
  }

  get pillarPageTotal(): number {
    return this.draft?.pillars.reduce((total, pillar) => total + this.pillarPages(pillar), 0) ?? 0;
  }

  pillarPages(pillar: StrategyPillar): number {
    return this.layers?.detected?.clusters.find((cluster) => cluster.slug === pillar.clusterSlug)?.pagesCount ?? 0;
  }

  pillarGaps(pillar: StrategyPillar): number {
    return this.overview?.opportunities?.filter((gap) => gap.pillar === pillar.name).length ?? 0;
  }

  csv(value: unknown): string {
    return Array.isArray(value) ? value.join(', ') : '';
  }
  split(text: string): string[] {
    return text.split(/[,\n]/).map((v) => v.trim()).filter(Boolean);
  }
  setText(key: StrategyField, value: string): void {
    (this.draft as unknown as Record<string, unknown>)[key] = value.trim() ? value : null;
  }
  setList(key: StrategyField, value: string): void {
    (this.draft as unknown as Record<string, unknown>)[key] = this.split(value);
  }
  source(key: StrategyField): string {
    const p = this.layers?.provenance[key];
    return !p || p === 'none' ? 'none' : p;
  }
  sourceLabel(key: StrategyField): string {
    const s = this.source(key);
    return s === 'approved' ? 'Aprobado' : s === 'suggested' ? 'Del sitio' : 'Vacío';
  }
  pillarLabel(i: number): string {
    const p: Provenance | undefined = this.layers?.pillarProvenance?.[i];
    return p === 'approved' ? 'Aprobado' : p === 'suggested' ? 'Del sitio' : 'Sin guardar';
  }
  /** Plans split articles by weight among included pillars (editorial-plan-context). */
  share(p: StrategyPillar): number {
    const total = (this.draft?.pillars ?? []).filter((x) => x.included).reduce((sum, x) => sum + (x.weight || 0), 0);
    return total ? Math.round(((p.weight || 0) / total) * 100) : 0;
  }
  get unlinkedClusters() {
    const linked = new Set((this.draft?.pillars ?? []).map((p) => p.clusterSlug));
    return (this.layers?.detected?.clusters ?? []).filter((c) => !linked.has(c.slug)).slice(0, 12);
  }

  loadStrategy(): void {
    this.layers = null;
    this.draft = null;
    this.coverage = null;
    if (!this.selectedSiteId) return;
    this.intel.getStrategy(this.selectedSiteId).subscribe({
      next: (layers) => this.applyLayers(layers),
      error: () => (this.strategyError = 'The editorial strategy could not be loaded.'),
    });
  }
  private applyLayers(layers: StrategyLayers): void {
    this.layers = layers;
    this.resetDraft();
  }
  resetDraft(): void {
    this.editingPillar = null;
    this.draft = this.layers ? structuredClone(this.layers.effective) : null;
    this.strategyError = '';
  }
  save(): void {
    if (!this.draft || this.saving) return;
    this.saving = true;
    this.strategyError = '';
    this.intel.saveStrategy(this.selectedSiteId, this.draft, this.note || undefined).subscribe({
      next: (res) => {
        this.saving = false;
        this.note = '';
        this.loadVersions();
        this.applyLayers(res.layers);
        if (this.tab === 'pillars') this.loadOverview();
        this.toast.success('Estrategia guardada como versión ' + res.version + '.');
      },
      error: (err) => {
        this.saving = false;
        this.strategyError = err?.error?.error?.message || 'The strategy could not be saved.';
      },
    });
  }
  regenerate(): void {
    this.saving = true;
    this.intel.regenerateSuggestion(this.selectedSiteId).subscribe({
      next: (res) => {
        this.saving = false;
        this.applyLayers(res.layers);
        this.toast.success(res.generated ? 'Suggestions refreshed (' + res.source + '). Approved values were kept.' : 'No site profile yet; index the website first.');
      },
      error: () => {
        this.saving = false;
        this.strategyError = 'Suggestions could not be refreshed.';
      },
    });
  }
  loadVersions(): void {
    if (!this.selectedSiteId) return;
    this.versionsLoading = true;
    this.versionsError = '';
    this.intel.listVersions(this.selectedSiteId).subscribe({
      next: (response) => {
        this.versions = response.items;
        this.versionsLoading = false;
      },
      error: () => {
        this.versionsError = 'No se pudo cargar el historial.';
        this.versionsLoading = false;
      },
    });
  }
  restore(version: number): void {
    this.saving = true;
    this.intel.restoreVersion(this.selectedSiteId, version).subscribe({
      next: (res) => {
        this.saving = false;
        this.loadVersions();
        this.applyLayers(res.layers);
        this.toast.success('Restored version ' + version + ' as version ' + res.version + '.');
      },
      error: () => {
        this.saving = false;
        this.strategyError = 'That version could not be restored.';
      },
    });
  }
  addPillar(name = '', clusterSlug: string | null = null, keywords: string[] = []): void {
    const pillar: StrategyPillar = { name, description: null, subtopics: [], keywords, weight: 1, included: true, clusterSlug };
    this.draft?.pillars.push(pillar);
    this.editingPillar = pillar;
  }
  removePillar(i: number): void {
    if (this.editingPillar === this.draft?.pillars[i]) this.editingPillar = null;
    this.draft?.pillars.splice(i, 1);
  }
  investigate(p: StrategyPillar): void {
    if (!p.clusterSlug) return;
    const slug = p.clusterSlug;
    this.intel.getClusterCoverage(this.selectedSiteId, slug).subscribe({
      next: (c) => {
        this.coverage = c;
        this.coverageFor = slug;
      },
      error: () => this.toast.error('Coverage could not be loaded.'),
    });
  }
  /** Always the top bar active site; the shell re-creates the page when it changes. */
  selectedSiteId = '';
  overview: SiteIntelligenceOverview | null = null;
  loading = true;
  indexing = false;
  loadError = '';
  pages: SiteIndexedPageRow[] = [];
  seoSearch = '';
  seoQuery = '';
  seoImpact = '';
  openSeoSignal: string | null = null;

  get seoSignals() {
    return (this.overview?.seoSignals ?? []).filter((signal) => signal.of > 0).map((signal) => ({
      ...signal,
      ...(SEO_LABELS[signal.id] ?? { name: signal.label, type: 'Inventario', action: 'Revisa las páginas de la muestra.' }),
      reach: signal.count === 0 ? '—' : signal.count / signal.of >= .5 ? 'Alto' : signal.count / signal.of >= .1 ? 'Medio' : 'Bajo',
    }));
  }

  seoSignalKey(_index: number, signal: { id: string }): string { return signal.id; }

  get seoOpenCount(): number {
    return this.seoSignals.filter((signal) => signal.count > 0).length;
  }

  get seoHighCount(): number {
    return this.seoSignals.filter((signal) => signal.reach === 'Alto').length;
  }

  get filteredSeoSignals() {
    const search = this.seoQuery.trim().toLowerCase();
    return this.seoSignals.filter((signal) =>
      (!this.seoImpact || signal.reach === this.seoImpact) &&
      (!search || `${signal.name} ${signal.type}`.toLowerCase().includes(search)),
    );
  }
  pagesTotal = 0;
  page = 1;
  pageQuery = '';
  pageCrawlState = '';
  openPageId: string | null = null;
  pagesLoading = false;
  pagesError = '';
  private pagesRequest = 0;
  readonly crawlStateLabels: Record<string, string> = { extracted: 'Analizada', failed: 'Fallida', stale: 'Desactualizada', discovered: 'Descubierta', skipped: 'Omitida' };

  applyPageFilters(): void {
    this.page = 1;
    this.loadPages();
  }

  /** A crawl started here, or one already running server-side (e.g. from onboarding). */
  get busy(): boolean {
    return this.indexing || Boolean(this.overview?.indexing);
  }

  /** Only the topic groups the crawl actually filled; a TV guide has no "commercial" group to show. */
  get topicGroups(): Array<{ label: string; items: string[] }> {
    const p = this.overview?.profile;
    if (!p) return [];
    return [
      { label: 'Evergreen', items: p.evergreenTopics },
      { label: 'News', items: p.newsTopics },
      { label: 'Commercial', items: p.commercialTopics },
      { label: 'Sports', items: p.sportsTopics },
    ].filter((g) => g.items?.length);
  }

  failedPages(data: SiteIntelligenceOverview): number {
    return data.evidence?.failed ?? data.pageStates['failed'] ?? 0;
  }

  get healthySitemaps(): number {
    return this.overview?.sitemaps.filter((sitemap) => sitemap.status === 'fetched').length ?? 0;
  }

  ngOnInit(): void {
    this.selectedSiteId = this.appContext.activeSite()?.id ?? '';
    this.load();
  }

  load(): void {
    if (!this.selectedSiteId) {
      this.loading = false;
      return;
    }
    this.loading = true;
    this.loadError = '';
    this.editorialContext.update({ area: 'intelligence', siteId: this.selectedSiteId });
    this.loadStrategy();
    this.loadVersions();
    this.loadOverview();
  }

  private loadOverview(): void {
    this.api.getSiteIntelligence(this.selectedSiteId).subscribe({
      next: (overview) => {
        this.overview = overview;
        this.indexing = false; // from here the server's overview.indexing tells whether the crawl still runs
        this.loading = false;
        this.loadPages();
      },
      error: () => {
        this.loadError = 'Site intelligence could not be loaded. Try again.';
        this.loading = false;
      },
    });
  }

  loadPages(): void {
    if (!this.selectedSiteId) return;
    const request = ++this.pagesRequest;
    this.pagesLoading = true;
    this.pagesError = '';
    this.openPageId = null;
    this.api.listSiteIntelligencePages(this.selectedSiteId, { q: this.pageQuery || undefined, crawlState: this.pageCrawlState || undefined, page: this.page, pageSize: 25 }).subscribe({
      next: (response) => {
        if (request !== this.pagesRequest) return;
        this.pagesLoading = false;
        this.pages = response.items;
        this.pagesTotal = response.total;
      },
      error: () => {
        if (request !== this.pagesRequest) return;
        this.pagesLoading = false;
        this.pagesError = 'No se pudo cargar el inventario.';
      },
    });
  }

  goPage(target: number): void {
    this.page = target;
    this.loadPages();
  }

  indexSite(): void {
    if (!this.selectedSiteId || this.indexing) return;
    this.indexing = true;
    this.api.indexSite(this.selectedSiteId, {}).subscribe({
      next: () => {
        this.toast.success('Site indexing started. The workspace stays responsive while it runs.');
        setTimeout(() => this.load(), 2500);
      },
      error: (err) => {
        this.indexing = false;
        this.loadError = err?.error?.error?.message || 'Indexing could not be started.';
      },
    });
  }

  crawlChanged(): void {
    if (!this.selectedSiteId || this.indexing) return;
    this.indexing = true;
    this.api.indexSite(this.selectedSiteId, { crawl: true, changedOnly: true }).subscribe({
      next: () => {
        this.toast.success('Changed-page crawl started.');
        setTimeout(() => this.load(), 2500);
      },
      error: (err) => {
        this.indexing = false;
        this.loadError = err?.error?.error?.message || 'Crawl could not be started.';
      },
    });
  }
}
