import { ChangeDetectionStrategy, Component, HostListener, computed, effect, inject, signal, untracked } from '@angular/core';
import type { Subscription } from 'rxjs';
import { SocialChannelPickerComponent } from '../../../components/social/social-channel-picker.component';
import { SOCIAL_CHANNELS, socialChannelFromRoute } from '../../../components/social/social-channel';
import { SocialNavComponent } from '../../../components/social/social-nav.component';
import { CHANNEL_LABELS } from '../../../components/social/social-labels';
import { AppEmptyStateComponent } from '../../../components/ui/app-empty-state.component';
import type {
  SocialCampaign, SocialChannel, SocialStrategyConfig, SocialStrategyPatch, StrategyLevelName, StrategyScopeQuery, StrategyTemplate, StrategyVersion, StrategyView,
} from '../../../models/social-engine.models';
import { AppContextService } from '../../../services/app-context.service';
import { ConfirmService } from '../../../services/confirm.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { StrategyCampaignsComponent } from './strategy-campaigns.component';
import { StrategyEditorComponent, type SectionEdit } from './strategy-editor.component';
import {
  LEVEL_LABELS, errorMessageOf, parseStrategyIssue, sameJson, withEdit, type SectionKey, type StrategyIssue,
} from './strategy-model';
import { StrategyPreviewComponent } from './strategy-preview.component';
import { StrategyVersionsComponent } from './strategy-versions.component';

type Tab = 'strategy' | 'preview' | 'versions' | 'campaigns';
const TABS: ReadonlyArray<readonly [Tab, string]> = [['strategy', 'Estrategia'], ['preview', 'Ver cómo quedaría'], ['versions', 'Versiones'], ['campaigns', 'Campañas']];
const LEVELS: readonly StrategyLevelName[] = ['site', 'channel', 'campaign', 'tenant'];

@Component({
  selector: 'app-social-strategy-page',
  standalone: true,
  imports: [
    SocialNavComponent, SocialChannelPickerComponent, AppEmptyStateComponent, TPipe,
    StrategyEditorComponent, StrategyPreviewComponent, StrategyVersionsComponent, StrategyCampaignsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="au-page">
      <app-social-nav />
      <h2 class="visually-hidden">{{ 'Estrategia' | t }}</h2>
      <p class="au-muted" style="margin-bottom: 12px">{{ 'Qué publicar, para quién, con qué tono y cada cuánto. La automatización de cada red usa esto para planificar y escribir.' | t }}</p>

      @if (!siteId()) {
        <app-empty-state icon="inbox" [title]="'Elige un sitio para ver su estrategia' | t" />
      } @else {
        @if (!canManage()) {
          <div class="au-banner au-banner--info" role="status">{{ 'Puedes ver la estrategia, pero para cambiarla necesitas el permiso de gestión de proyectos.' | t }}</div>
        }
        <nav class="au-tabs au-tabs--sub" [attr.aria-label]="'Vistas de la estrategia' | t">
          @for (item of tabs; track item[0]) {
            <button type="button" class="au-tab" [class.is-active]="tab() === item[0]" [attr.aria-current]="tab() === item[0] ? 'page' : null" (click)="setTab(item[0])">{{ item[1] | t }}</button>
          }
          @if (anyDirty()) { <span class="au-badge au-badge--warning ss-dirty">{{ 'Cambios sin guardar' | t }}</span> }
        </nav>

        @switch (tab()) {
          @case ('strategy') {
            <div class="ss-scope">
              <div class="au-field">
                <label class="au-field__label" for="st-level">{{ 'Dónde se aplica' | t }}</label>
                <select id="st-level" class="au-select" (change)="onLevel($event)">
                  @for (item of levels; track item) {
                    <option [value]="item" [selected]="item === level()" [disabled]="item === 'tenant' && !canWorkspace()">{{ levelLabels[item] | t }}</option>
                  }
                </select>
              </div>
              @if (level() === 'channel') {
                <div class="au-field">
                  <label class="au-field__label" for="st-channel">{{ 'Red' | t }}</label>
                  <select id="st-channel" class="au-select" (change)="onChannel($event)">
                    @for (item of channels; track item) { <option [value]="item" [selected]="item === channel()">{{ channelLabels[item] | t }}</option> }
                  </select>
                </div>
              }
              @if (level() === 'campaign') {
                <div class="au-field">
                  <label class="au-field__label" for="st-campaign">{{ 'Campaña' | t }}</label>
                  <select id="st-campaign" class="au-select" (change)="onCampaign($event)">
                    <option value="" [selected]="!campaignId()">{{ 'Elige una campaña' | t }}</option>
                    @for (item of campaigns(); track item.id) { <option [value]="item.id" [selected]="item.id === campaignId()">{{ item.name }}</option> }
                  </select>
                </div>
              }
            </div>
            <p class="au-field__hint">{{ levelHints[level()] | t }}</p>

            @if (loading()) {
              <div class="au-skeleton" style="height: 160px" aria-busy="true"></div>
            } @else if (loadError()) {
              <div class="au-banner au-banner--error" role="alert">
                {{ 'No se pudo cargar la estrategia.' | t }}
                <button type="button" class="au-btn au-btn--secondary au-btn--sm" (click)="load()">{{ 'Reintentar' | t }}</button>
              </div>
            } @else if (level() === 'campaign' && !campaignId()) {
              <p class="au-empty-note">{{ (campaigns().length ? 'Elige una campaña para ver su estrategia.' : 'Todavía no hay campañas. Crea una en la pestaña Campañas.') | t }}</p>
            } @else if (view(); as current) {
              @if (canEdit()) {
                <div class="ss-template">
                  <div class="au-field">
                    <label class="au-field__label" for="st-template">{{ 'Empezar desde una plantilla' | t }}</label>
                    <select id="st-template" class="au-select" (change)="templateId.set($any($event.target).value)">
                      <option value="" [selected]="!templateId()">{{ 'Elige el tipo de negocio' | t }}</option>
                      @for (item of current.templates; track item.id) { <option [value]="item.id" [selected]="item.id === templateId()">{{ item.label | t }}</option> }
                    </select>
                  </div>
                  <button type="button" class="au-btn au-btn--secondary" [disabled]="!template()" (click)="applyTemplate()">{{ 'Usar plantilla' | t }}</button>
                </div>
                @if (template(); as chosen) { <p class="au-field__hint">{{ chosen.description | t }} {{ 'Sustituye esas secciones; el resto se queda como está. No se guarda hasta que pulses Guardar.' | t }}</p> }
              }
              <app-strategy-editor [config]="merged()" [provenance]="current.effective.provenance" [draft]="draft()" [issue]="issue()" [resets]="resets()" [readOnly]="!canEdit()"
                (edit)="onEdit($event)" (resetSection)="onReset($event)" (undoReset)="onUndo($event)" />

              @if (canEdit() && (dirty() || saving())) {
                <div class="ss-save">
                  <div class="au-field">
                    <label class="au-field__label" for="st-note">{{ 'Nota del cambio (opcional)' | t }}</label>
                    <input id="st-note" class="au-input" maxlength="500" [value]="note()" (input)="note.set($any($event.target).value)" />
                  </div>
                  <button type="button" class="au-btn au-btn--primary" [disabled]="saving()" (click)="save()">{{ (saving() ? 'Guardando…' : 'Guardar estrategia') | t }}</button>
                  <button type="button" class="au-btn au-btn--ghost" [disabled]="saving()" (click)="discard()">{{ 'Descartar cambios' | t }}</button>
                </div>
              }
            }
          }
          @case ('preview') {
            <app-social-channel-picker [channel]="previewChannel()" />
            <app-strategy-preview [siteId]="siteId()" [channel]="previewChannel()" [dirty]="dirty()" [config]="view()?.effective?.config ?? null" />
          }
          @case ('versions') {
            <div class="ss-scope">
              <p class="au-muted">{{ levelLabels[level()] | t }}{{ scopeSuffix() }}</p>
            </div>
            @if (versionsLoading()) {
              <div class="au-skeleton" style="height: 96px" aria-busy="true"></div>
            } @else if (versionsError()) {
              <div class="au-banner au-banner--error" role="alert">{{ 'No se pudo cargar el historial.' | t }}</div>
            } @else {
              <app-strategy-versions [versions]="versions()" [canEdit]="canEdit()" [busy]="saving()" (restore)="restore($event)" />
            }
          }
          @case ('campaigns') {
            <app-strategy-campaigns [siteId]="siteId()" [campaigns]="campaigns()" [loading]="campaignsLoading()" [loadError]="campaignsError()" [canEdit]="canManage()"
              (changed)="loadCampaigns()" (openStrategy)="openCampaign($event)" (dirtyChange)="campaignDirty.set($event)" />
          }
        }
      }
    </div>
  `,
  styles: [`
    .ss-dirty { margin-left: auto; align-self: center; }
    .ss-scope { display: flex; flex-wrap: wrap; gap: 12px; margin: var(--au-s3, 12px) 0 var(--au-s1, 4px); }
    .ss-scope > .au-field { flex: 1 1 200px; max-width: 320px; }
    .ss-scope p { margin: 0; }
    .ss-template { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; margin: var(--au-s3, 12px) 0 var(--au-s1, 4px); }
    .ss-template > .au-field { flex: 1 1 240px; max-width: 360px; }
    .ss-save { position: sticky; bottom: 0; display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; margin-top: var(--au-s4, 20px); padding: var(--au-s3, 12px) 0; background: var(--au-surface); border-top: 1px solid var(--au-border); }
    .ss-save > .au-field { flex: 1 1 240px; max-width: 420px; }
    /* The bar floats over the end of the page: fields scrolled into view stop above it. */
    :host ::ng-deep :is(input, select, textarea, button, summary) { scroll-margin-bottom: 180px; }
  `],
})
export class SocialStrategyPageComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly context = inject(AppContextService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly routeChannel = socialChannelFromRoute();

  readonly tabs = TABS;
  readonly levels = LEVELS;
  readonly channels = SOCIAL_CHANNELS;
  readonly levelLabels = LEVEL_LABELS;
  readonly channelLabels = CHANNEL_LABELS;
  readonly levelHints: Record<StrategyLevelName, string> = {
    tenant: 'Vale para todos los sitios del espacio de trabajo que no lo cambien. Solo quien gestiona el espacio puede editarlo.',
    site: 'Vale para todas las redes de este sitio.',
    channel: 'Solo cambia lo que esa red hace distinto del resto del sitio.',
    campaign: 'Solo cambia lo que esa campaña hace distinto mientras está activa.',
  };

  readonly siteId = computed(() => this.context.activeSite()?.id ?? null);
  readonly tab = signal<Tab>('strategy');
  readonly level = signal<StrategyLevelName>('site');
  readonly channel = signal<SocialChannel>(this.routeChannel() ?? 'instagram');
  readonly campaignId = signal<string | null>(null);
  readonly previewChannel = computed<SocialChannel>(() => this.routeChannel() ?? 'instagram');

  readonly view = signal<StrategyView | null>(null);
  readonly draft = signal<SocialStrategyPatch>({});
  readonly resets = signal<SectionKey[]>([]);
  readonly note = signal('');
  readonly templateId = signal('');
  readonly loading = signal(false);
  readonly loadError = signal(false);
  readonly saving = signal(false);
  readonly issue = signal<StrategyIssue | null>(null);

  readonly versions = signal<StrategyVersion[]>([]);
  readonly versionsLoading = signal(false);
  readonly versionsError = signal(false);
  readonly campaigns = signal<SocialCampaign[]>([]);
  readonly campaignsLoading = signal(false);
  readonly campaignsError = signal(false);
  readonly campaignDirty = signal(false);

  readonly canManage = computed(() => this.context.can('projects.manage'));
  readonly canWorkspace = computed(() => this.context.can('workspace.manage'));
  readonly canEdit = computed(() => this.canManage() && (this.level() !== 'tenant' || this.canWorkspace()));
  /** The sections this level already stored. Tenant: the server does not give it back, so it starts empty. */
  private readonly initial = computed<SocialStrategyPatch>(() => (this.view()?.level?.patch ?? {}));
  readonly dirty = computed(() => !sameJson(this.draft(), this.initial()));
  readonly anyDirty = computed(() => this.dirty() || this.campaignDirty());
  readonly merged = computed<SocialStrategyConfig>(() => ({ ...this.view()!.effective.config, ...this.draft() }) as SocialStrategyConfig);
  readonly template = computed<StrategyTemplate | null>(() => this.view()?.templates.find((item) => item.id === this.templateId()) ?? null);

  private loadSub?: Subscription;

  constructor() {
    effect(() => { this.siteId(); untracked(() => this.loadCampaigns()); });
    effect(() => { this.siteId(); this.level(); this.channel(); this.campaignId(); untracked(() => this.load()); });
  }

  @HostListener('window:beforeunload', ['$event'])
  warnOnLeave(event: BeforeUnloadEvent) {
    if (this.anyDirty()) event.preventDefault();
  }

  scopeSuffix = () => (this.level() === 'channel' ? ` · ${tr(CHANNEL_LABELS[this.channel()])}` : this.level() === 'campaign' ? ` · ${this.campaigns().find((c) => c.id === this.campaignId())?.name ?? ''}` : '');

  private scope(): StrategyScopeQuery & { level: StrategyLevelName } {
    const level = this.level();
    return { level, ...(level === 'channel' ? { channel: this.channel() } : {}), ...(level === 'campaign' && this.campaignId() ? { campaignId: this.campaignId()! } : {}) };
  }

  private show(view: StrategyView) {
    this.view.set(view);
    this.draft.set(view.level?.patch ?? {});
    this.resets.set([]);
    this.issue.set(null);
    this.note.set('');
  }

  load() {
    const siteId = this.siteId();
    this.loadSub?.unsubscribe();
    this.loadError.set(false);
    this.view.set(null);
    if (!siteId || (this.level() === 'campaign' && !this.campaignId())) { this.loading.set(false); return; }
    this.loading.set(true);
    const scope = this.scope();
    this.loadSub = this.api.getStrategy(siteId, scope).subscribe({
      next: (view) => { this.show(view); this.loading.set(false); },
      error: () => { this.loadError.set(true); this.loading.set(false); },
    });
    if (this.tab() === 'versions') this.loadVersions();
  }

  loadVersions() {
    const siteId = this.siteId();
    if (!siteId || (this.level() === 'campaign' && !this.campaignId())) { this.versions.set([]); return; }
    this.versionsLoading.set(true);
    this.versionsError.set(false);
    this.api.listStrategyVersions(siteId, this.scope()).subscribe({
      next: ({ items }) => { this.versions.set(items); this.versionsLoading.set(false); },
      error: () => { this.versionsError.set(true); this.versionsLoading.set(false); },
    });
  }

  loadCampaigns() {
    const siteId = this.siteId();
    if (!siteId) return;
    this.campaignsLoading.set(true);
    this.campaignsError.set(false);
    this.api.listCampaigns(siteId).subscribe({
      next: ({ items }) => { this.campaigns.set(items); this.campaignsLoading.set(false); },
      error: () => { this.campaignsError.set(true); this.campaignsLoading.set(false); },
    });
  }

  private async askToDiscard(): Promise<boolean> {
    const ok = await this.confirm.confirm({
      title: tr('Cambios sin guardar'), message: tr('Si sigues, se pierden los cambios que no has guardado.'),
      confirmLabel: tr('Descartar y seguir'), cancelLabel: tr('Volver'), danger: true,
    });
    if (ok) this.campaignDirty.set(false);
    return ok;
  }
  /** True when the person may go on: nothing unsaved, or they accepted losing it. */
  private mayLeave = async () => !this.anyDirty() || this.askToDiscard();

  async setTab(tab: Tab) {
    if (tab === this.tab()) return;
    // Leaving the campaigns tab closes its form, so only that form's own edits matter there.
    if (this.tab() === 'campaigns' && this.campaignDirty() && !(await this.askToDiscard())) return;
    this.tab.set(tab);
    if (tab === 'versions') this.loadVersions();
  }

  async onLevel(event: Event) {
    const select = event.target as HTMLSelectElement;
    if (!(await this.mayLeave())) { select.value = this.level(); return; }
    this.level.set(select.value as StrategyLevelName);
    if (this.level() === 'campaign' && !this.campaignId()) this.campaignId.set(this.campaigns()[0]?.id ?? null);
  }
  async onChannel(event: Event) {
    const select = event.target as HTMLSelectElement;
    if (!(await this.mayLeave())) { select.value = this.channel(); return; }
    this.channel.set(select.value as SocialChannel);
  }
  async onCampaign(event: Event) {
    const select = event.target as HTMLSelectElement;
    if (!(await this.mayLeave())) { select.value = this.campaignId() ?? ''; return; }
    this.campaignId.set(select.value || null);
  }
  /** From the campaigns tab: open that campaign's own strategy. */
  async openCampaign(id: string) {
    if (!(await this.mayLeave())) return;
    this.level.set('campaign');
    this.campaignId.set(id);
    this.tab.set('strategy');
  }

  onEdit({ key, value }: SectionEdit) {
    this.draft.update((draft) => withEdit(draft, key, value));
    this.resets.update((list) => list.filter((entry) => entry !== key));
    if (this.issue()?.section === key) this.issue.set(null);
  }
  onReset(key: SectionKey) {
    this.draft.update((draft) => withEdit(draft, key, undefined));
    this.resets.update((list) => [...list, key]);
    if (this.issue()?.section === key) this.issue.set(null);
  }
  onUndo(key: SectionKey) {
    this.draft.update((draft) => withEdit(draft, key, this.initial()[key]));
    this.resets.update((list) => list.filter((entry) => entry !== key));
  }
  applyTemplate() {
    const chosen = this.template();
    if (!chosen) return;
    this.draft.update((draft) => ({ ...draft, ...structuredClone(chosen.patch) }));
    this.resets.update((list) => list.filter((key) => !(key in chosen.patch)));
    this.issue.set(null);
  }
  discard() {
    this.draft.set(structuredClone(this.initial()));
    this.resets.set([]);
    this.issue.set(null);
  }

  save() {
    const siteId = this.siteId();
    if (!siteId || !this.canEdit() || this.saving() || !this.dirty()) return;
    this.saving.set(true);
    this.issue.set(null);
    const note = this.note().trim();
    this.api.saveStrategy(siteId, { ...this.scope(), patch: this.draft(), ...(note ? { note } : {}) }).subscribe({
      next: (view) => {
        this.saving.set(false);
        this.show(view);
        this.toast.success(tr('Estrategia guardada.'));
        if (this.tab() === 'versions') this.loadVersions();
      },
      error: (error) => {
        this.saving.set(false);
        const issue = parseStrategyIssue(errorMessageOf(error));
        this.issue.set(issue);
        this.toast.error(issue ? tr('Hay un valor no válido. Revisa el campo marcado.') : error?.status === 403 ? tr('No tienes permiso para cambiar esta estrategia.') : tr('No se pudo guardar la estrategia. Inténtalo de nuevo.'));
      },
    });
  }

  async restore(version: number) {
    const siteId = this.siteId();
    if (!siteId || this.saving()) return;
    const ok = await this.confirm.confirm({
      title: tr('Restaurar la versión {n}', { n: version }),
      message: this.dirty() ? tr('La versión pasará a ser la activa y se perderán los cambios sin guardar. El historial se conserva.') : tr('La versión pasará a ser la activa. El historial se conserva.'),
      confirmLabel: tr('Restaurar'), cancelLabel: tr('Cancelar'),
    });
    if (!ok) return;
    this.saving.set(true);
    this.api.restoreStrategy(siteId, { ...this.scope(), version }).subscribe({
      next: (view) => { this.saving.set(false); this.show(view); this.loadVersions(); this.toast.success(tr('Versión restaurada.')); },
      error: () => { this.saving.set(false); this.toast.error(tr('No se pudo restaurar la versión.')); },
    });
  }
}
