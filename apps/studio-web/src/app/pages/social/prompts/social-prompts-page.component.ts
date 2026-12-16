import { ChangeDetectionStrategy, Component, HostListener, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { forkJoin, map } from 'rxjs';
import { SocialNavComponent } from '../../../components/social/social-nav.component';
import { AppEmptyStateComponent } from '../../../components/ui/app-empty-state.component';
import type { SocialCampaign, SocialSurface, SocialSurfaceId } from '../../../models/social-engine.models';
import { apiErrorMessage } from '../../../services/api-error';
import { AppContextService } from '../../../services/app-context.service';
import { ConfirmService } from '../../../services/confirm.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { PromptSurfacePanelComponent } from './prompt-surface-panel.component';
import { SURFACE_GROUPS, surfaceState, type LibraryPreset } from './prompts-model';

const NONE: LibraryPreset[] = [];
const STATE_LABELS = { unavailable: 'No disponible', custom: 'Personalizado', default: 'Predeterminado' } as const;
const STATE_TONES = { unavailable: 'neutral', custom: 'success', default: 'outline' } as const;

@Component({
  selector: 'app-social-prompts-page',
  standalone: true,
  imports: [SocialNavComponent, AppEmptyStateComponent, PromptSurfacePanelComponent, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .pp { display: grid; grid-template-columns: minmax(240px, 320px) minmax(0, 1fr); gap: var(--au-s5, 24px); align-items: start; }
    .pp__group { margin: 0 0 var(--au-s4, 16px); }
    .pp__group h3 { margin: 0 0 4px; font-size: var(--au-fs-body-sm); font-weight: 600; }
    .pp__row { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: baseline; justify-content: space-between; width: 100%; text-align: left; padding: 8px; border: 0; border-top: 1px solid var(--au-border); background: transparent; color: inherit; font: inherit; cursor: pointer; }
    .pp__row:hover { background: var(--au-surface-hover); }
    .pp__row[aria-current='true'] { background: var(--au-surface-selected); }
    @media (max-width: 800px) { .pp { grid-template-columns: minmax(0, 1fr); } }
  `],
  template: `
    <div class="au-page">
      <app-social-nav />
      <h2 class="visually-hidden">{{ 'Prompts' | t }}</h2>
      <p class="au-muted" style="margin-bottom: 16px">{{ 'Los textos con los que Auctorio pide cada tarea a la IA. Las piezas sin etiqueta usan los de Auctorio. Puedes escribir los tuyos, probarlos sin coste y publicarlos para que se usen.' | t }}</p>

      @if (!context.can('prompts.manage')) {
        <app-empty-state icon="lock" title="No tienes permiso para ver los prompts" text="Pide a una persona administradora que te dé el permiso de prompts." />
      } @else if (!siteId()) {
        <app-empty-state title="Elige un sitio" text="Los prompts se prueban y se asignan sobre un sitio." />
      } @else if (loading()) {
        <div class="au-skeleton" style="height: 220px" role="status" [attr.aria-label]="'Cargando…' | t"></div>
      } @else if (error()) {
        <p class="au-banner au-banner--error" role="alert">{{ error() }}</p>
        <button type="button" class="au-btn au-btn--secondary" (click)="load()">{{ 'Reintentar' | t }}</button>
      } @else if (!groups().length) {
        <app-empty-state title="No hay prompts disponibles" text="El servidor no ha devuelto ninguna pieza que se pueda personalizar." />
      } @else {
        <div class="pp">
          <nav [attr.aria-label]="'Piezas que se pueden personalizar' | t">
            @for (group of groups(); track group.id) {
              <section class="pp__group">
                <h3>{{ group.label | t }}</h3>
                @for (item of group.items; track item.surface.id) {
                  <button type="button" class="pp__row" [attr.aria-current]="item.surface.id === activeId() ? 'true' : null" (click)="select(item.surface.id)">
                    <span>{{ item.surface.label | t }}</span>
                    @if (item.state !== 'default') { <span class="au-badge au-badge--{{ tones[item.state] }}">{{ labels[item.state] | t }}</span> }
                  </button>
                }
              </section>
            }
          </nav>
          <div>
            @if (selected(); as surface) {
              <app-prompt-surface-panel [surface]="surface" [parentLabel]="parentLabel()" [presets]="presetsOf(surface.id)" [siteId]="siteId()!"
                [campaigns]="campaigns()" [canEdit]="true" (changed)="reload()" (dirtyChange)="dirty.set($event)" />
            } @else {
              <app-empty-state icon="edit" title="Elige una pieza" text="Selecciona una a la izquierda para ver y cambiar su texto." />
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class SocialPromptsPageComponent {
  readonly context = inject(AppContextService);
  private readonly api = inject(SocialEngineApiService);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly labels = STATE_LABELS;
  readonly tones = STATE_TONES;
  readonly siteId = computed(() => this.context.activeSite()?.id ?? null);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly dirty = signal(false);
  private readonly surfaces = signal<SocialSurface[]>([]);
  private readonly presets = signal<LibraryPreset[]>([]);
  readonly campaigns = signal<SocialCampaign[]>([]);
  readonly selectedId = toSignal(this.route.queryParamMap.pipe(map((p) => p.get('surface'))), { initialValue: this.route.snapshot.queryParamMap.get('surface') });
  /** On a wide screen the first piece opens by itself; on a narrow one the list comes first. */
  private readonly wide = typeof matchMedia === 'function' && matchMedia('(min-width: 801px)').matches;
  readonly activeId = computed(() => this.selectedId() ?? (this.wide ? this.groups()[0]?.items[0]?.surface.id ?? null : null));
  readonly selected = computed(() => this.surfaces().find((s) => s.id === this.activeId()) ?? null);

  /** Surfaces by what they do; one the groups do not name still shows, in a last group. */
  readonly groups = computed(() => {
    const byId = new Map(this.surfaces().map((s) => [s.id, s]));
    const named = new Set<string>(SURFACE_GROUPS.flatMap((g) => g.surfaces));
    const rest = this.surfaces().filter((s) => !named.has(s.id));
    return [...SURFACE_GROUPS.map((g) => ({ id: g.id, label: g.label, ids: g.surfaces })), { id: 'other', label: 'Otras', ids: rest.map((s) => s.id) }]
      .map((g) => ({ id: g.id, label: g.label, items: g.ids.flatMap((id) => { const surface = byId.get(id); return surface ? [{ surface, state: surfaceState(surface, this.presetsOf(id)) }] : []; }) }))
      .filter((g) => g.items.length);
  });
  readonly parentLabel = computed(() => {
    const s = this.selected();
    return s?.kind === 'fragment' && s.parent ? tr(this.surfaces().find((x) => x.id === s.parent)?.label ?? '') : null;
  });

  constructor() {
    if (this.context.can('prompts.manage')) this.load();
  }

  private readonly bySurface = computed(() => this.presets().reduce((map, p) => map.set(p.surface, [...(map.get(p.surface) ?? []), p]), new Map<SocialSurfaceId, LibraryPreset[]>()));
  presetsOf(surface: SocialSurfaceId): LibraryPreset[] { return this.bySurface().get(surface) ?? NONE; }

  @HostListener('window:beforeunload', ['$event'])
  warnUnsaved(event: BeforeUnloadEvent): void { if (this.dirty()) event.preventDefault(); }

  load(): void {
    const siteId = this.siteId();
    if (!siteId) return;
    this.loading.set(true);
    this.error.set('');
    forkJoin([this.api.listSocialSurfaces(), this.api.listSocialPrompts(), this.api.listCampaigns(siteId)]).subscribe({
      next: ([surfaces, library, campaigns]) => {
        this.surfaces.set(surfaces.items); this.presets.set(library.items); this.campaigns.set(campaigns.items); this.loading.set(false);
      },
      error: (e) => { this.error.set(apiErrorMessage(e, tr('No se pudieron cargar los prompts.'))); this.loading.set(false); },
    });
  }

  /** After a change on the server: refresh the library without the loading state, so the open editor stays. */
  reload(): void {
    this.api.listSocialPrompts().subscribe({ next: (library) => this.presets.set(library.items) });
  }

  async select(id: SocialSurfaceId): Promise<void> {
    if (id === this.selectedId()) return;
    if (this.dirty() && !(await this.confirm.confirm({ title: tr('Cambios sin guardar'), message: tr('Si cambias de pieza se pierde lo que has escrito.'), confirmLabel: tr('Descartar y cambiar'), danger: true }))) return;
    this.dirty.set(false);
    await this.router.navigate([], { relativeTo: this.route, queryParams: { surface: id }, queryParamsHandling: 'merge' });
  }
}
