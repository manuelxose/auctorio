import { TPipe } from '../services/studio-i18n.service';
import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import { StudioApiService } from '../services/studio-api.service';
import { ToastService } from '../services/toast.service';
import { SseService } from '../services/sse.service';
import { AppIconComponent } from '../components/ui/app-icon.component';
import { AppEmptyStateComponent } from '../components/ui/app-empty-state.component';
import type { OperationItem, OperationStatus } from '../models/studio.models';

const STATUS_TABS: Array<{ id: OperationStatus | 'all'; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'running', label: 'En curso' },
  { id: 'retrying', label: 'En reintento' },
  { id: 'queued', label: 'En espera' },
  { id: 'succeeded', label: 'Completados' },
  { id: 'failed', label: 'Fallidos' },
  { id: 'partial', label: 'Parciales' },
  { id: 'cancelled', label: 'Cancelados' },
];

@Component({
  selector: 'app-activity-page',
  standalone: true,
  imports: [TPipe, CommonModule, FormsModule, RouterLink, AppIconComponent, AppEmptyStateComponent],
  template: `
    <section class="au-page advanced-page advanced-jobs">
      <header class="au-page__header">
        <div>
          <p class="au-page__eyebrow">{{ 'Auctorio / Herramientas avanzadas' | t }}</p>
          <h1 class="au-page__title">{{ 'Trabajos en segundo plano' | t }}</h1>
          <p class="au-page__subtitle">{{ 'Seguimiento de indexaciones, generación, importaciones y distribución.' | t }}</p>
        </div>
        <div class="au-page__actions"><button class="au-btn au-btn--secondary au-btn--sm" type="button" (click)="load()" [disabled]="loading"><app-icon name="refresh"></app-icon>{{ 'Actualizar' | t }}</button></div>
      </header>

      <div class="au-banner au-banner--error" *ngIf="loadError">
        <app-icon name="warning"></app-icon>
        <span class="au-banner__text">{{ loadError }}</span>
        <button class="au-banner__action" type="button" (click)="load()">{{ 'Reintentar' | t }}</button>
      </div>

      <dl class="advanced-kpis" [attr.aria-label]="'Resumen de trabajos' | t" *ngIf="!loading && !loadError">
        <div class="au-stat">
          <dt class="au-stat__label">{{ 'Ejecutándose' | t }}</dt>
          <dd class="au-stat__value">{{ counts['running'] ?? 0 }}</dd>
          <dd class="au-stat__note">{{ 'Con progreso registrado' | t }}</dd>
        </div>
        <div class="au-stat">
          <dt class="au-stat__label">{{ 'En espera' | t }}</dt>
          <dd class="au-stat__value">{{ counts['queued'] ?? 0 }}</dd>
          <dd class="au-stat__note">{{ 'Pendientes de ejecución' | t }}</dd>
        </div>
        <div class="au-stat advanced-stat--warning">
          <dt class="au-stat__label">{{ 'Fallidos' | t }}</dt>
          <dd class="au-stat__value">{{ counts['failed'] ?? 0 }}</dd>
          <dd class="au-stat__note">{{ 'Requieren atención' | t }}</dd>
        </div>
        <div class="au-stat advanced-stat--good">
          <dt class="au-stat__label">{{ 'Completados' | t }}</dt>
          <dd class="au-stat__value">{{ counts['succeeded'] ?? 0 }}</dd>
          <dd class="au-stat__note">{{ 'Finalizados correctamente' | t }}</dd>
        </div>
      </dl>

      <section class="au-panel au-panel--padded" aria-labelledby="job-progress">
        <div class="advanced-card-header">
          <h2 class="au-panel__title" id="job-progress">{{ 'Operaciones y progreso' | t }}</h2>
          <p>{{ 'Consulta la fase, la duración y las acciones disponibles para cada trabajo.' | t }}</p>
        </div>
        <div class="au-tabs" role="group" [attr.aria-label]="'Operation status' | t">
          <button
            class="au-tab"
            type="button"
            *ngFor="let tab of statusTabs"
            [class.is-active]="activeStatus === tab.id"
            [attr.aria-pressed]="activeStatus === tab.id"
            (click)="selectStatus(tab.id)"
          >
            {{ tab.label | t }}
            <span class="au-tab__count" *ngIf="counts[tab.id]">{{ counts[tab.id] }}</span>
          </button>
        </div>

        <div class="au-toolbar advanced-filter-bar" role="search">
          <label class="au-search au-flex-1">
            <app-icon name="search"></app-icon>
            <input class="au-search__input" type="search" [placeholder]="'Buscar trabajo, tipo o sitio…' | t" [(ngModel)]="search" (input)="debouncedLoad()" [attr.aria-label]="'Search operations' | t" />
          </label>
          <a class="au-btn au-btn--ghost au-btn--sm" routerLink="." [queryParams]="{ tab: 'failed' }" *ngIf="view !== 'failed'">{{ 'Ver fallidos' | t }}</a>
        </div>

        <div class="au-skeleton-list" *ngIf="loading" [attr.aria-label]="'Loading operations' | t">
          <div class="au-skeleton" *ngFor="let _ of [1, 2, 3]" style="height: 64px"></div>
        </div>

        <app-empty-state *ngIf="!loading && !loadError && items.length === 0" icon="activity" [title]="'Ninguna operación coincide' | t" text="Ajusta el estado o la búsqueda para consultar otros trabajos."></app-empty-state>

        <div class="au-panel au-table-wrap au-table-wrap--scrollable" *ngIf="items.length > 0" role="region" [attr.aria-label]="'Background job results' | t" tabindex="0">
          <table class="au-table au-table--hover au-table--keep-columns">
            <thead>
              <tr>
                <th scope="col">{{ 'Operación' | t }}</th>
                <th scope="col">{{ 'Estado' | t }}</th>
                <th scope="col">{{ 'Progreso' | t }}</th>
                <th scope="col">{{ 'Inicio' | t }}</th>
                <th scope="col">{{ 'Duración' | t }}</th>
                <th scope="col" class="au-table__actions"><span class="au-visually-hidden">{{ 'Actions' | t }}</span></th>
              </tr>
            </thead>
            <tbody>
              <tr *ngFor="let item of items" [class.is-row-error]="item.status === 'failed'">
                <td data-label="Operation">
                  <div class="au-cell-title">
                    <div>
                      <button class="au-cell-title__name au-link-button" type="button" (click)="openDetail(item)">{{ typeLabel(item.type) | t }}</button>
                      <div class="au-cell-title__meta">
                        {{ item.phase || '—' }} · Reintentos: {{ item.retryCount }}
                        <ng-container *ngIf="item.entityType"> · {{ item.entityType }}</ng-container>
                      </div>
                    </div>
                  </div>
                </td>
                <td data-label="Status">
                  <span class="au-badge" [class]="badgeClass(item.status)">{{ statusLabel(item.status) | t }}</span>
                </td>
                <td data-label="Progress">
                  <div class="au-progress" role="progressbar" [attr.aria-valuenow]="item.progress" aria-valuemin="0" aria-valuemax="100">
                    <span class="au-progress__bar" [style.width.%]="item.progress"></span>
                  </div>
                  <span class="au-table__meta">{{ item.progress }}%<ng-container *ngIf="item.totalSteps > 0"> · {{ item.completedSteps }}/{{ item.totalSteps }}</ng-container></span>
                </td>
                <td data-label="Started">{{ item.startedAt ? (item.startedAt | date: 'short') : 'Queued' }}</td>
                <td data-label="Duration">{{ durationLabel(item) | t }}</td>
                <td class="au-table__actions">
                  <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="openDetail(item)">{{ 'Ver detalle' | t }}</button>
                  <button class="au-btn au-btn--ghost au-btn--sm" type="button" *ngIf="canRetry(item)" (click)="retry(item)">{{ 'Reintentar' | t }}</button>
                  <button class="au-btn au-btn--ghost au-btn--sm" type="button" *ngIf="canCancel(item)" (click)="cancel(item)">{{ 'Cancelar' | t }}</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="au-pagination" *ngIf="totalPages > 1">
          <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="goPage(page - 1)" [disabled]="page <= 1">Anterior</button>
          <span class="au-pagination__meta">Page {{ page }} of {{ totalPages }} · {{ total }} operations</span>
          <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="goPage(page + 1)" [disabled]="page >= totalPages">Siguiente</button>
        </div>

      </section>

      <section class="au-panel au-panel--padded advanced-followup" aria-labelledby="job-information">
        <div class="advanced-card-header"><h2 class="au-panel__title" id="job-information">{{ 'Información adecuada para usuarios' | t }}</h2><p>{{ 'Diagnostica el progreso y consulta las acciones disponibles.' | t }}</p></div>
        <div class="advanced-grid-2">
          <div class="advanced-callout"><strong>{{ 'Progreso de la operación' | t }}</strong><p>{{ 'El detalle muestra la fase y los pasos registrados por Studio.' | t }}</p></div>
          <div class="advanced-callout"><strong>{{ 'Fallos y reintentos' | t }}</strong><p>{{ 'Abre una operación fallida para ver el diagnóstico y las opciones de reintento.' | t }}</p></div>
        </div>
      </section>

      <!-- Detail drawer -->
      <div class="au-drawer-backdrop" *ngIf="detail" (click)="detail = null"></div>
      <aside class="au-drawer" *ngIf="detail" role="dialog" aria-modal="true" [attr.aria-label]="'Operation details: ' + typeLabel(detail.type)">
        <header class="au-drawer__head">
          <h2 class="au-drawer__title">{{ typeLabel(detail.type) | t }}</h2>
          <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="detail = null" [attr.aria-label]="'Close details' | t">
            <app-icon name="close"></app-icon>
          </button>
        </header>
        <dl class="au-detail-grid">
          <dt>{{ 'Status' | t }}</dt><dd>{{ statusLabel(detail.status) | t }}</dd>
          <dt>{{ 'Progress' | t }}</dt><dd>{{ detail.progress }}% ({{ detail.completedSteps }}/{{ detail.totalSteps }})</dd>
          <dt>{{ 'Phase' | t }}</dt><dd>{{ detail.phase || '—' }}</dd>
          <dt>{{ 'Started' | t }}</dt><dd>{{ detail.startedAt ? (detail.startedAt | date: 'medium') : 'Queued' }}</dd>
          <dt>{{ 'Finished' | t }}</dt><dd>{{ detail.finishedAt ? (detail.finishedAt | date: 'medium') : '—' }}</dd>
          <dt>{{ 'Duration' | t }}</dt><dd>{{ durationLabel(detail) | t }}</dd>
          <dt>{{ 'Retries' | t }}</dt><dd>{{ detail.retryCount }}</dd>
          <dt>{{ 'Type' | t }}</dt><dd>{{ detail.type }}</dd>
          <dt>{{ 'Error code' | t }}</dt><dd>{{ detail.errorCode || '—' }}</dd>
        </dl>
        <div class="au-banner au-banner--error" *ngIf="detail.errorSummary">
          <app-icon name="warning"></app-icon>
          <span class="au-banner__text">{{ detail.errorSummary }}</span>
        </div>
        <div class="au-form__actions">
          <button class="au-btn au-btn--primary au-btn--sm" type="button" *ngIf="canRetry(detail)" (click)="retry(detail)">{{ 'Reintentar' | t }}</button>
          <button class="au-btn au-btn--ghost au-btn--sm" type="button" *ngIf="canCancel(detail)" (click)="cancel(detail)">{{ 'Cancelar' | t }}</button>
          <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="detail = null">{{ 'Close' | t }}</button>
        </div>
      </aside>
    </section>
  `,
})
export class ActivityPageComponent implements OnInit, OnDestroy {
  private readonly api = inject(StudioApiService);
  private readonly toast = inject(ToastService);
  private readonly sse = inject(SseService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private requestVersion = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private sseUnsubscribe: (() => void) | null = null;
  private sseSubscription: Subscription | null = null;
  private tabSubscription: Subscription | null = null;
  view: 'active' | 'history' | 'failed' | 'all' = 'all';

  get statusTabs(): typeof STATUS_TABS {
    const allowed = this.view === 'active' ? ['queued', 'running', 'retrying'] : this.view === 'failed' ? ['failed'] : this.view === 'history' ? ['succeeded', 'partial', 'failed', 'cancelled'] : STATUS_TABS.map((tab) => tab.id);
    return STATUS_TABS.filter((tab) => tab.id === 'all' || allowed.includes(tab.id));
  }
  activeStatus: OperationStatus | 'all' = 'all';
  search = '';
  page = 1;
  pageSize = 20;
  total = 0;
  counts: Partial<Record<string, number>> = {};
  items: OperationItem[] = [];
  loading = true;
  loadError = '';
  detail: OperationItem | null = null;

  get totalPages(): number {
    return Math.max(1, Math.ceil(this.total / this.pageSize));
  }

  ngOnInit(): void {
    this.tabSubscription = this.route.queryParamMap.subscribe((params) => {
      const tab = params.get('tab');
      this.view = tab === 'active' || tab === 'history' || tab === 'failed' ? tab : 'all';
      const status = params.get('status');
      const allowed = this.view === 'active' ? ['queued', 'running', 'retrying'] : this.view === 'failed' ? ['failed'] : this.view === 'history' ? ['succeeded', 'partial', 'failed', 'cancelled'] : STATUS_TABS.map((tab) => tab.id);
      this.activeStatus = status && allowed.includes(status) ? status as OperationStatus : this.view === 'failed' ? 'failed' : 'all';
      this.page = 1;
      this.load();
    });
    this.sseUnsubscribe = this.sse.subscribe((event) => {
      if (event.type.startsWith('operation.')) {
        this.refreshSilently();
      }
    });
    this.sseSubscription = this.sse.connection$.subscribe();
  }

  ngOnDestroy(): void {
    this.tabSubscription?.unsubscribe();
    this.sseUnsubscribe?.();
    this.sseSubscription?.unsubscribe();
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
  }

  load(): void {
    const version = ++this.requestVersion;
    this.loading = true;
    this.loadError = '';
    this.api.listOperations({
      page: this.page,
      pageSize: this.pageSize,
      status: this.activeStatus === 'all' ? this.view : this.activeStatus,
      search: this.search || undefined,
    }).subscribe({
      next: (response) => {
        if (version !== this.requestVersion) return;
        this.items = response.items;
        this.total = response.total;
        this.counts = response.counts;
        this.loading = false;
        if (this.detail) {
          this.detail = response.items.find((item) => item.id === this.detail?.id) ?? this.detail;
        }
      },
      error: () => {
        if (version !== this.requestVersion) return;
        this.loading = false;
        this.loadError = 'Operations could not be loaded. Try again.';
      },
    });
  }

  private refreshSilently(): void {
    const version = ++this.requestVersion;
    this.api.listOperations({
      page: this.page,
      pageSize: this.pageSize,
      status: this.activeStatus === 'all' ? this.view : this.activeStatus,
      search: this.search || undefined,
    }).subscribe({
      next: (response) => {
        if (version !== this.requestVersion) return;
        this.loading = false;
        this.items = response.items;
        this.total = response.total;
        this.counts = response.counts;
        if (this.detail) {
          this.detail = response.items.find((item) => item.id === this.detail?.id) ?? this.detail;
        }
      },
      error: () => { if (version === this.requestVersion) this.loading = false; },
    });
  }

  debouncedLoad(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
    this.searchTimer = setTimeout(() => {
      this.page = 1;
      this.load();
    }, 350);
  }

  selectStatus(status: OperationStatus | 'all'): void {
    this.activeStatus = status;
    this.page = 1;
    this.load();
    void this.router.navigate([], {
      queryParams: { status: status === 'all' ? null : status },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  goPage(page: number): void {
    this.page = page;
    this.load();
  }

  openDetail(item: OperationItem): void {
    this.detail = item;
  }

  canRetry(item: OperationItem): boolean {
    if (item.status !== 'failed' && item.status !== 'partial') {
      return false;
    }
    const retryable = Boolean(item.metadata && typeof item.metadata === 'object' && (item.metadata as Record<string, unknown>)['retryable']);
    return retryable || item.status === 'partial';
  }

  canCancel(item: OperationItem): boolean {
    return ['queued', 'running', 'retrying'].includes(item.status);
  }

  retry(item: OperationItem): void {
    this.api.retryOperation(item.id).subscribe({
      next: () => {
        this.toast.success('Operation queued for retry.');
        this.detail = null;
        this.load();
      },
      error: (err) => this.toast.error(err?.error?.error?.message || 'Retry failed.'),
    });
  }

  cancel(item: OperationItem): void {
    this.api.cancelOperation(item.id).subscribe({
      next: () => {
        this.toast.info('Operation cancelled.');
        this.detail = null;
        this.load();
      },
      error: (err) => this.toast.error(err?.error?.error?.message || 'Cancellation failed.'),
    });
  }

  typeLabel(type: string): string {
    return type.replace(/_/g, ' ');
  }

  statusLabel(status: OperationStatus): string {
    switch (status) {
      case 'queued': return 'Queued';
      case 'running': return 'Running';
      case 'retrying': return 'Retrying';
      case 'succeeded': return 'Succeeded';
      case 'partial': return 'Partially succeeded';
      case 'failed': return 'Failed';
      case 'cancelled': return 'Cancelled';
      default: return status;
    }
  }

  badgeClass(status: OperationStatus): string {
    switch (status) {
      case 'succeeded': return 'au-badge--success';
      case 'running':
      case 'queued':
      case 'retrying': return 'au-badge--warning';
      case 'failed': return 'au-badge--danger';
      case 'partial': return 'au-badge--warning';
      default: return 'au-badge--neutral';
    }
  }

  durationLabel(item: OperationItem): string {
    if (!item.startedAt) {
      return '—';
    }
    const end = item.finishedAt ? new Date(item.finishedAt).getTime() : Date.now();
    const ms = Math.max(0, end - new Date(item.startedAt).getTime());
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) {
      return `${seconds}s`;
    }
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) {
      return `${minutes}m ${seconds % 60}s`;
    }
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${minutes % 60}m`;
  }
}
