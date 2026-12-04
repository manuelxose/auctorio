import { tr } from '../services/studio-i18n.service';
import { TPipe } from '../services/studio-i18n.service';
import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Observable, Subscription, forkJoin, of } from 'rxjs';
import { AppContextService } from '../services/app-context.service';
import { ConfirmService } from '../services/confirm.service';
import { EditorialContextService } from '../services/editorial-context.service';
import { ToastService } from '../services/toast.service';
import { PlanningApiService, apiMessage, isRunning } from '../services/planning-api.service';
import { AppIconComponent } from '../components/ui/app-icon.component';
import { AppEmptyStateComponent } from '../components/ui/app-empty-state.component';
import { PlanGeneratorComponent } from '../components/planning/plan-generator.component';
import { BacklogAction, PlanBacklogViewComponent } from '../components/planning/plan-backlog-view.component';
import { PlanPipelineViewComponent } from '../components/planning/plan-pipeline-view.component';
import { PlanItemDrawerComponent } from '../components/planning/plan-item-drawer.component';
import { addDays, localDate, shortageText } from '../components/planning/planning-utils';
import { sectionFor } from '../layout/studio-nav';
import type { OperationItem, StudioSite } from '../models/studio.models';
import type { PlanDetail, PlanGenerationAccepted, PlanItem } from '../models/planning.models';

type View = 'backlog' | 'pipeline';

/** Planning workspace: plan switcher, two views over the same items (dates live in Calendar), plan actions and the item drawer. */
@Component({
  selector: 'app-editorial-plan-page',
  standalone: true,
  imports: [TPipe, 
    CommonModule, FormsModule, RouterLink, AppIconComponent, AppEmptyStateComponent,
    PlanGeneratorComponent, PlanBacklogViewComponent, PlanPipelineViewComponent, PlanItemDrawerComponent,
  ],
  styles: [
    `
      .pw-bar { display: flex; flex-wrap: wrap; align-items: end; gap: var(--au-s3); margin-bottom: var(--au-s3); }
      .pw-bar__switch { display: flex; flex-direction: column; gap: var(--au-s1); min-width: min(100%, 280px); flex: 1 1 280px; max-width: 460px; }
      .pw-bar__label { font-size: var(--au-fs-caption); color: var(--au-muted); }
      .pw-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--au-s3); padding: var(--au-s3) var(--au-s4); border-bottom: 1px solid var(--au-border); }
      .pw-head h2 { margin: 0; font-size: var(--au-fs-h3, 1.1rem); overflow-wrap: anywhere; }
      .pw-head p { margin: 2px 0 0; color: var(--au-muted); font-size: var(--au-fs-body-sm); }
      .pw-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--au-s2); }
      .pw-extend { display: flex; flex-wrap: wrap; align-items: end; gap: var(--au-s2); padding: var(--au-s3) var(--au-s4); border-bottom: 1px solid var(--au-border); background: var(--au-surface-2); }
      .pw-op { padding: var(--au-s3) var(--au-s4); border-bottom: 1px solid var(--au-border); }
      .pw-body { padding: var(--au-s3) var(--au-s4); }
      .pw-warn { margin: var(--au-s3) var(--au-s4) 0; }
      @media (max-width: 640px) {
        .pw-head, .pw-body, .pw-op, .pw-extend { padding-left: var(--au-s3); padding-right: var(--au-s3); }
      }
    `,
  ],
  template: `
    <section class="au-page advanced-page advanced-plan">
      <header class="au-page__header au-page__header--split">
        <div>
          <p class="au-page__eyebrow">{{ 'Auctorio / Herramientas avanzadas' | t }}</p>
          <h1 class="au-page__title">{{ 'Plan editorial' | t }}</h1>
          <p class="au-page__subtitle">{{ 'Backlog de temas, briefs editables y fases de producción. La agenda vive en Calendario.' | t }}</p>
        </div>
        <div class="au-page__actions">
          <button class="au-btn au-btn--primary" type="button" (click)="showGenerator = !showGenerator" [attr.aria-expanded]="showGenerator">
            <app-icon name="sparkles"></app-icon>
            {{ showGenerator ? 'Ocultar generador' : 'Crear plan' }}
          </button>
          <a class="au-btn au-btn--ghost" routerLink="/studio/calendar">
            <app-icon name="calendar"></app-icon>
            {{ 'Abrir calendario' | t }}
          </a>
        </div>
      </header>

      <div class="au-banner au-banner--error" *ngIf="loadError" role="alert">
        <app-icon name="warning"></app-icon>
        <span class="au-banner__text">{{ loadError }}</span>
        <button class="au-banner__action" type="button" (click)="load()">{{ 'Retry' | t }}</button>
      </div>

      <section class="au-panel au-mb-3" *ngIf="showGenerator || (!loading && visiblePlans().length === 0 && !loadError)">
        <header class="au-panel__header">
          <div>
            <h2 class="au-panel__title">{{ 'Generate a plan' | t }}</h2>
            <p class="au-panel__subtitle">{{ 'Period, cadence and destination. AI proposes briefs to review; nothing is written until you approve.' | t }}</p>
          </div>
        </header>
        <div class="au-panel--padded">
          <app-plan-generator [sites]="sites" [initialSiteId]="siteId" [initialPillar]="initialPillar" [busy]="!!activeOp" (generate)="generate($event)"></app-plan-generator>
        </div>
      </section>

      <dl class="advanced-kpis" [attr.aria-label]="'Resumen del plan' | t" *ngIf="plan && !detailLoading">
        <div class="au-stat">
          <dt class="au-stat__label">{{ 'Temas del plan' | t }}</dt>
          <dd class="au-stat__value">{{ items().length }}</dd>
          <dd class="au-stat__note">{{ 'Todos los estados' | t }}</dd>
        </div>
        <div class="au-stat advanced-stat--warning">
          <dt class="au-stat__label">{{ 'Por aprobar' | t }}</dt>
          <dd class="au-stat__value">{{ count('proposed') }}</dd>
          <dd class="au-stat__note">{{ 'Propuestas iniciales' | t }}</dd>
        </div>
        <div class="au-stat">
          <dt class="au-stat__label">{{ 'En producción' | t }}</dt>
          <dd class="au-stat__value">{{ count('approved') + count('content_pending') + count('generating') + count('content_ready') + count('review_required') }}</dd>
          <dd class="au-stat__note">{{ 'Aprobados y en preparación' | t }}</dd>
        </div>
        <div class="au-stat advanced-stat--good">
          <dt class="au-stat__label">{{ 'Programados o publicados' | t }}</dt>
          <dd class="au-stat__value">{{ count('scheduled') + count('published') }}</dd>
          <dd class="au-stat__note">{{ 'Calendario y publicación' | t }}</dd>
        </div>
      </dl>

      <div class="pw-bar workspace-banner" *ngIf="visiblePlans().length > 0">
        <label class="pw-bar__switch">
          <span class="pw-bar__label">{{ 'Plan' | t }}</span>
          <select class="au-select" [ngModel]="plan?.id || ''" (ngModelChange)="selectPlan($event)">
            <option *ngFor="let entry of visiblePlans()" [value]="entry.id">{{ entry.name }} · {{ entry.dateFrom | date: 'MMM d' }} to {{ entry.dateTo | date: 'MMM d' }}</option>
          </select>
        </label>
        <label class="au-checkbox"><input type="checkbox" [(ngModel)]="showArchived" (ngModelChange)="onArchivedToggle()" /> {{ 'Show archived' | t }}</label>
      </div>

      <section class="au-panel" *ngIf="plan" [attr.aria-busy]="!!activeOp">
        <div class="advanced-card-header advanced-plan-heading">
          <h2 class="au-panel__title">{{ view === 'backlog' ? 'Backlog de propuestas' : 'Pipeline de producción' }}</h2>
          <p>{{ view === 'backlog' ? 'Cada tema es un brief con intención, palabras clave y evidencia.' : 'Fases del mismo plan editorial.' }}</p>
        </div>
        <header class="pw-head">
          <div>
            <h2>{{ plan.name }}</h2>
            <p>
              {{ plan.dateFrom | date: 'mediumDate' }} to {{ plan.dateTo | date: 'mediumDate' }} · {{ plan.timezone }}
              <span class="au-badge" [ngClass]="'au-badge--' + planTone(plan.status)">{{ plan.status }}</span>
            </p>
          </div>
          <div class="pw-actions">
            <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="!!activeOp || plan.status === 'archived'" (click)="fillMissing()" [title]="unfilledCount() ? unfilledCount() + ' slots are empty' : 'Every slot is filled'">
              <app-icon name="refresh"></app-icon> {{ 'Fill missing slots' | t }}<ng-container *ngIf="unfilledCount()"> ({{ unfilledCount() }})</ng-container>
            </button>
            <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="!!activeOp || plan.status === 'archived'" (click)="toggleExtend()" [attr.aria-expanded]="extending">
              <app-icon name="plus"></app-icon> {{ 'Extend' | t }}
            </button>
            <button class="au-btn au-btn--ghost au-btn--sm" type="button" [disabled]="!!activeOp || plan.status === 'archived'" (click)="archive()">
              <app-icon name="archive"></app-icon> {{ 'Archive' | t }}
            </button>
            <button class="au-btn au-btn--ghost au-btn--sm au-btn--danger-ghost" type="button" [disabled]="!!activeOp || plan.status === 'generating'" (click)="deletePlan()">
              <app-icon name="trash"></app-icon> {{ 'Delete' | t }}
            </button>
          </div>
        </header>
        <p class="au-banner au-banner--warning" role="status" *ngIf="shortage(plan.generatedOutput?.shortage) as text">{{ text }} <a routerLink="/studio/seo-research">{{ 'Ver investigación' | t }}</a></p>

        <form class="pw-extend" *ngIf="extending" (ngSubmit)="extend()">
          <label class="au-field">
            <span class="au-field__label">{{ 'New end date' | t }}</span>
            <input class="au-input" type="date" name="extendTo" [(ngModel)]="extendTo" [min]="extendMin()" required />
          </label>
          <button class="au-btn au-btn--primary au-btn--sm" type="submit" [disabled]="!extendTo || extendTo < extendMin()">Generate extra slots</button>
          <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="extending = false">{{ 'Cancel' | t }}</button>
          <p class="au-hint">Only slots after {{ plan.dateTo | date: 'mediumDate' }} are generated. Existing proposals stay untouched.</p>
        </form>

        <div class="pw-op" *ngIf="activeOp" role="status" aria-live="polite">
          <div class="au-progress" role="progressbar" [attr.aria-label]="'Operation progress' | t" [attr.aria-valuenow]="opPercent()" aria-valuemin="0" aria-valuemax="100">
            <span class="au-progress__bar" [style.width.%]="opPercent()"></span>
          </div>
          <p class="au-hint au-mt-1">
            {{ opLabel }}: {{ activeOp.phase || 'Queued' }}<ng-container *ngIf="activeOp.totalSteps"> · {{ activeOp.completedSteps }} of {{ activeOp.totalSteps }}</ng-container>
          </p>
        </div>
        <p class="au-visually-hidden" role="status" aria-live="polite">{{ announce }}</p>
        <div class="au-banner au-banner--warning pw-warn" *ngIf="notice" role="status">
          <app-icon name="warning"></app-icon>
          <span class="au-banner__text">{{ notice }}</span>
        </div>
        <div class="au-banner au-banner--error pw-warn" *ngIf="error" role="alert">
          <app-icon name="warning"></app-icon>
          <span class="au-banner__text">{{ error }}</span>
        </div>

        <div class="pw-body">

          <div class="au-skeleton" *ngIf="detailLoading">{{ 'Loading plan…' | t }}</div>
          <ng-container *ngIf="!detailLoading">
            <app-empty-state *ngIf="items().length === 0" icon="plan" [title]="'This plan has no proposals' | t" text="Use Fill missing slots to generate proposals for the empty slots."></app-empty-state>
            <ng-container *ngIf="items().length > 0">
              <app-plan-backlog-view *ngIf="view === 'backlog'" [items]="items()" [timezone]="plan.timezone" [busy]="bulkBusy || !!activeOp" (open)="openItem($event)" (action)="onBacklogAction($event)"></app-plan-backlog-view>
              <app-plan-pipeline-view *ngIf="view === 'pipeline'" [items]="items()" [timezone]="plan.timezone" (open)="openItem($event)"></app-plan-pipeline-view>
            </ng-container>
          </ng-container>
        </div>
      </section>
    </section>

    <app-plan-item-drawer *ngIf="openedItem && plan" [item]="openedItem" [timezone]="plan.timezone" [siteId]="plan.siteId" (changed)="onDrawerChanged($event)" (closed)="closeItem()"></app-plan-item-drawer>
  `,
})
export class EditorialPlanPageComponent implements OnInit, OnDestroy {
  private readonly api = inject(PlanningApiService);
  private readonly appContext = inject(AppContextService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  private readonly context = inject(EditorialContextService);
  private readonly route = inject(ActivatedRoute);
  private opSub: Subscription | null = null;

  sites: StudioSite[] = [];
  siteId = '';
  plans: PlanDetail[] = [];
  plan: PlanDetail | null = null;
  openedItem: PlanItem | null = null;
  loading = true;
  detailLoading = false;
  loadError = '';
  error = '';
  notice = '';
  announce = '';
  showGenerator = false;
  /** From ?pillar=: prefills the generator's priority topic. */
  initialPillar = '';
  showArchived = false;
  extending = false;
  extendTo = '';
  /** Backlog or Pipeline, picked in the sidebar (?tab=). */
  view: View = 'backlog';
  activeOp: OperationItem | null = null;
  opLabel = '';
  bulkBusy = false;
  private pendingItemId: string | null = null;

  ngOnInit(): void {
    this.sites = this.appContext.sites();
    this.siteId = this.appContext.activeSite()?.id ?? this.sites[0]?.id ?? '';
    const query = this.route.snapshot.queryParamMap;
    this.initialPillar = query.get('pillar')?.trim() ?? '';
    // ?new=1 (Overview "Plan the next 30 days") and ?pillar= open the generator; ?plan=&item= (Calendar) open an item.
    if (this.initialPillar || query.get('new')) this.showGenerator = true;
    this.pendingItemId = query.get('item');
    this.route.queryParamMap.subscribe((params) => (this.view = sectionFor('/studio/plan', params.get('tab')) as View));
    this.context.update({ area: 'plan', siteId: this.siteId || null });
    this.load(query.get('plan') ?? undefined);
  }

  ngOnDestroy(): void {
    this.opSub?.unsubscribe();
    this.context.clear(['area', 'siteId', 'planId', 'planItemId', 'periodFrom', 'periodTo']);
  }

  visiblePlans(): PlanDetail[] {
    return this.plans.filter((entry) => this.showArchived || entry.status !== 'archived' || entry.id === this.plan?.id);
  }
  items(): PlanItem[] {
    return this.plan?.items ?? [];
  }
  count(status: string): number {
    return this.items().filter((item) => item.status === status).length;
  }
  readonly shortage = shortageText;
  unfilledCount(): number {
    return this.plan?.generatedOutput?.unfilledSlots?.length ?? 0;
  }
  planTone(status: string): string {
    return status === 'ready' ? 'success' : status === 'failed' ? 'danger' : status === 'generating' || status === 'partial' ? 'warning' : 'neutral';
  }
  opPercent(): number {
    const op = this.activeOp;
    return op && op.totalSteps ? Math.round((op.completedSteps / op.totalSteps) * 100) : 0;
  }

  load(selectId?: string): void {
    this.loading = true;
    this.loadError = '';
    this.api.listPlans(this.appContext.activeSite()?.id).subscribe({
      next: (response) => {
        this.plans = response.items;
        this.loading = false;
        const target = selectId ?? this.plan?.id ?? this.visiblePlans()[0]?.id;
        if (target) this.selectPlan(target);
      },
      error: (err) => {
        this.loading = false;
        this.loadError = apiMessage(err, 'Editorial plans could not be loaded. Try again.');
      },
    });
  }

  onArchivedToggle(): void {
    if (this.plan && !this.visiblePlans().some((entry) => entry.id === this.plan?.id)) this.selectPlan(this.visiblePlans()[0]?.id ?? '');
  }

  selectPlan(planId: string): void {
    if (!planId) {
      this.plan = null;
      this.context.update({ planId: null, planItemId: null });
      return;
    }
    this.detailLoading = true;
    this.openedItem = null;
    this.error = '';
    this.notice = '';
    this.api.getPlan(planId).subscribe({
      next: (detail) => {
        this.plan = detail;
        this.detailLoading = false;
        this.plans = this.plans.map((entry) => (entry.id === detail.id ? { ...entry, ...detail } : entry));
        this.context.update({ planId: detail.id, siteId: detail.siteId ?? (this.siteId || null), planItemId: null });
        const pending = this.pendingItemId ? detail.items?.find((entry) => entry.id === this.pendingItemId) : null;
        this.pendingItemId = null;
        if (pending) this.openItem(pending);
      },
      error: (err) => {
        this.detailLoading = false;
        this.error = apiMessage(err, 'This plan could not be opened.');
      },
    });
  }

  private reload(): void {
    if (!this.plan) return;
    const id = this.plan.id;
    this.api.getPlan(id).subscribe({
      next: (detail) => {
        if (this.plan?.id !== id) return;
        this.plan = detail;
        if (this.openedItem) {
          const fresh = detail.items?.find((item) => item.id === this.openedItem?.id);
          if (fresh) this.openedItem = fresh;
        }
      },
      error: () => undefined,
    });
  }

  openItem(item: PlanItem): void {
    this.openedItem = item;
    this.context.update({ planItemId: item.id });
  }
  closeItem(): void {
    this.openedItem = null;
    this.context.update({ planItemId: null });
  }
  onDrawerChanged(event: { item?: PlanItem; regenerated?: boolean }): void {
    if (event.item && this.plan) {
      const updated = event.item;
      this.plan = { ...this.plan, items: this.items().map((item) => (item.id === updated.id ? { ...item, ...updated } : item)) };
      if (this.openedItem) this.openedItem = { ...this.openedItem, ...updated };
    }
    if (event.regenerated) this.reload();
  }

  // generate, fill and extend all follow a durable Operation for real progress.
  generate(payload: Record<string, unknown>): void {
    this.error = '';
    this.notice = '';
    this.track('Building plan', this.api.generatePlan(payload), (accepted) => {
      this.showGenerator = false;
      this.load(accepted.planId);
    });
  }
  fillMissing(): void {
    if (!this.plan) return;
    this.track('Filling empty slots', this.api.fillMissing(this.plan.id), () => this.reload());
  }
  toggleExtend(): void {
    this.extending = !this.extending;
    this.extendTo = this.extendMin();
  }
  extendMin(): string {
    return this.plan ? addDays(localDate(this.plan.dateTo, this.plan.timezone), 1) : '';
  }
  extend(): void {
    if (!this.plan || !this.extendTo) return;
    this.extending = false;
    this.track('Extending plan', this.api.extendPlan(this.plan.id, { dateTo: this.extendTo }), () => this.load(this.plan?.id));
  }
  async archive(): Promise<void> {
    if (!this.plan) return;
    const ok = await this.confirm.confirm({
      title: 'Archive this plan?',
      message: 'It leaves the plan list and calendar. Content already generated is kept.',
      confirmLabel: 'Archive',
    });
    if (!ok) return;
    this.api.updatePlan(this.plan.id, { status: 'archived' }).subscribe({
      next: () => {
        this.toast.success('Plan archived.');
        this.plan = null;
        this.load();
      },
      error: (err) => (this.error = apiMessage(err, 'The plan could not be archived.')),
    });
  }

  async deletePlan(): Promise<void> {
    if (!this.plan) return;
    const ok = await this.confirm.confirm({
      title: 'Delete this plan?',
      message: tr('"{name}" and its {v1} proposals are deleted. Articles already written stay in Articles. This cannot be undone.', { name: this.plan.name, v1: this.items().length }),
      confirmLabel: 'Delete plan',
      danger: true,
    });
    if (!ok) return;
    this.api.deletePlan(this.plan.id).subscribe({
      next: () => {
        this.toast.success('Plan deleted.');
        this.plan = null;
        this.load();
      },
      error: (err) => (this.error = apiMessage(err, 'The plan could not be deleted.')),
    });
  }

  private track(label: string, request: Observable<PlanGenerationAccepted>, done: (accepted: PlanGenerationAccepted) => void): void {
    this.opLabel = label;
    this.activeOp = { phase: 'Queued', completedSteps: 0, totalSteps: 0, status: 'queued' } as OperationItem;
    this.announce = `${label} started.`;
    request.subscribe({
      next: (accepted) => {
        const skipped = Array.isArray(accepted.skippedPast) ? accepted.skippedPast.length : accepted.skippedPast;
        this.activeOp = { ...this.activeOp!, totalSteps: accepted.expectedCount };
        this.opSub?.unsubscribe();
        this.opSub = this.api.watchOperation(accepted.operationId).subscribe({
          next: (op) => {
            this.activeOp = op;
            if (isRunning(op)) return;
            this.activeOp = null;
            if (op.status === 'failed') {
              this.error = op.errorSummary || `${label} failed.`;
              this.announce = this.error;
            } else {
              this.notice = skipped ? `${skipped} slot${skipped === 1 ? ' was' : 's were'} skipped because they are in the past.` : '';
              this.announce = `${label} finished.`;
              this.toast.success(tr('{label} finished.', { label: label }));
            }
            done(accepted);
          },
          error: () => {
            this.activeOp = null;
            this.error = 'Lost track of the operation. It keeps running; reload the plan.';
          },
        });
      },
      error: (err) => {
        this.activeOp = null;
        this.error = apiMessage(err, `${label} could not start.`);
        this.announce = this.error;
      },
    });
  }

  async onBacklogAction(action: BacklogAction): Promise<void> {
    if (!action.ids.length || this.bulkBusy) return;
    const n = action.ids.length;
    const noun = `${n} proposal${n === 1 ? '' : 's'}`;
    let run: Observable<unknown>;
    switch (action.kind) {
      case 'approve':
        run = this.api.bulkStatus(action.ids, 'approved');
        break;
      case 'reject':
        run = this.api.bulkStatus(action.ids, 'rejected');
        break;
      case 'delete': {
        const ok = await this.confirm.confirm({ title: tr('Delete {noun}?', { noun: noun }), message: 'Proposals that already generated content are not deleted. This cannot be undone.', confirmLabel: 'Delete', danger: true });
        if (!ok) return;
        run = this.api.bulkDelete(action.ids);
        break;
      }
      case 'reschedule': {
        const byId = new Map(this.items().map((item) => [item.id, item]));
        const calls = action.ids
          .map((id) => byId.get(id))
          .filter((item): item is PlanItem => !!item?.scheduledFor)
          .map((item) => this.api.updateItem(item.id, { scheduledFor: new Date(Date.parse(item.scheduledFor!) + action.days * 86400000).toISOString() }));
        run = calls.length ? forkJoin(calls) : of(null);
        break;
      }
      case 'regenerate':
        this.regenerateMany(action.ids);
        return;
    }
    this.bulkBusy = true;
    this.error = '';
    run.subscribe({
      next: () => {
        this.bulkBusy = false;
        this.announce = `${noun}: ${action.kind} done.`;
        this.toast.success(tr('{noun} updated.', { noun: noun }));
        this.reload();
      },
      error: (err: unknown) => {
        this.bulkBusy = false;
        this.error = apiMessage(err, `The ${action.kind} action failed. Some proposals may have changed; the list was reloaded.`);
        this.reload();
      },
    });
  }

  /** Regenerates one at a time: each regeneration is its own durable operation. */
  private regenerateMany(ids: string[]): void {
    const queue = [...ids];
    const total = queue.length;
    this.bulkBusy = true;
    this.opLabel = 'Regenerating proposals';
    const next = (): void => {
      const id = queue.shift();
      if (!id) {
        this.bulkBusy = false;
        this.activeOp = null;
        this.announce = `${total} proposals regenerated.`;
        this.reload();
        return;
      }
      this.activeOp = { phase: `Proposal ${total - queue.length} of ${total}`, completedSteps: total - queue.length - 1, totalSteps: total, status: 'running' } as OperationItem;
      this.api.regenerateItem(id).subscribe({
        next: (accepted) => {
          this.opSub?.unsubscribe();
          this.opSub = this.api.watchOperation(accepted.operationId).subscribe({
            next: (op) => {
              if (isRunning(op)) return;
              if (op.status === 'failed') this.error = op.errorSummary || 'One regeneration failed; the original proposal was kept.';
              next();
            },
            error: () => {
              this.error = 'Lost track of a regeneration.';
              this.bulkBusy = false;
              this.activeOp = null;
            },
          });
        },
        error: (err) => {
          this.error = apiMessage(err, 'A proposal could not be regenerated.');
          next();
        },
      });
    };
    next();
  }
}
