import { ChangeDetectionStrategy, Component, effect, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { PromptVersionStatus, SocialCampaign, SocialSurface } from '../../../models/social-engine.models';
import { apiErrorMessage } from '../../../services/api-error';
import { ConfirmService } from '../../../services/confirm.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { PromptAssignmentsComponent } from './prompt-assignments.component';
import { PromptVersionEditorComponent, type VersionDraft } from './prompt-version-editor.component';
import { VERSION_STATUS_LABELS, VERSION_STATUS_TONES, type LibraryPreset, type LibraryVersion } from './prompts-model';

type Editing = { presetId: string; versionId: string | null; start: VersionDraft; label: string };

/** Everything about one surface: what it is for, its versions and their actions, the editor, where each is used. */
@Component({
  selector: 'app-prompt-surface-panel',
  standalone: true,
  imports: [DatePipe, FormsModule, TPipe, PromptVersionEditorComponent, PromptAssignmentsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: grid; gap: var(--au-s4, 16px); min-width: 0; }
    :host > .au-btn { justify-self: start; }
    .sp__vars, .sp__rules { margin: 0; padding-left: 18px; font-size: var(--au-fs-body-sm); display: grid; gap: 2px; }
    .sp__ver { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 0; border-top: 1px solid var(--au-border); }
    .sp__ver > div { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .sp__ver p { margin: 0; flex-basis: 100%; font-size: var(--au-fs-caption); }
  `],
  template: `
    <header>
      <h3 class="au-panel__title">{{ surface().label | t }}</h3>
      <p class="au-muted">{{ surface().description | t }}</p>
      @if (parentLabel()) { <p class="au-hint">{{ 'Esta pieza no hace una llamada propia: su texto se suma a «{name}».' | t: { name: parentLabel() } }}</p> }
    </header>

    @if (!surface().available) {
      <p class="au-banner au-banner--warning" role="status">{{ surface().unavailableReason || 'Esta pieza no está disponible ahora.' | t }}</p>
    } @else {
      <details>
        <summary>{{ 'Lo que Auctorio añade y no se puede editar' | t }}</summary>
        <ul class="sp__rules au-mt-2">
          <li>{{ 'Los límites de cada red (caracteres, imágenes, formato).' | t }}</li>
          <li>{{ 'La regla de no inventar datos, cifras, precios, fechas ni citas.' | t }}</li>
          <li>{{ 'La forma exacta de la respuesta que el sistema necesita.' | t }}</li>
          <li>{{ 'Los temas, expresiones y hashtags prohibidos de la estrategia.' | t }}</li>
          <li>{{ 'El bloque que trata el texto de fuentes externas como datos, nunca como órdenes.' | t }}</li>
        </ul>
        <p class="au-hint">{{ 'Se colocan después de tu texto. «Comprobar y ver el texto final» te lo enseña completo.' | t }}</p>
      </details>

      @if (!presets().length) {
        <p class="au-muted">{{ 'Ahora se usa el texto predeterminado de Auctorio.' | t }}</p>
        @if (canEdit()) { <button type="button" class="au-btn au-btn--primary" [disabled]="busy()" (click)="create()">{{ 'Crear mi propia versión' | t }}</button> }
      }

      @for (preset of presets(); track preset.id) {
        <section [attr.aria-label]="preset.name">
          <h4 class="au-panel__title">{{ preset.name }}</h4>
          @for (v of preset.versions; track v.id) {
            <div class="sp__ver">
              <span>
                <strong>{{ 'Versión {n}' | t: { n: v.versionNumber } }}</strong>
                <span class="au-badge au-badge--{{ tones[v.status] }}">{{ statusLabels[v.status] | t }}</span>
                <span class="au-muted">{{ v.createdAt | date: 'dd/MM/yyyy' }}</span>
              </span>
              @if (canEdit()) {
                <div>
                  @if (v.status === 'draft') {
                    <button type="button" class="au-btn au-btn--secondary au-btn--sm" (click)="edit(preset, v)">{{ 'Editar' | t }}</button>
                    <button type="button" class="au-btn au-btn--primary au-btn--sm" (click)="publish(preset, v)">{{ 'Publicar' | t }}</button>
                  } @else {
                    <button type="button" class="au-btn au-btn--secondary au-btn--sm" (click)="edit(preset, v)">{{ 'Crear versión nueva a partir de esta' | t }}</button>
                    <button type="button" class="au-btn au-btn--ghost au-btn--sm" (click)="restore(preset, v)">{{ 'Restaurar' | t }}</button>
                  }
                  @if (v.status !== 'deprecated') { <button type="button" class="au-btn au-btn--danger-ghost au-btn--sm" (click)="retire(preset, v)">{{ 'Retirar' | t }}</button> }
                </div>
              }
              @if (v.notes) { <p class="au-muted">{{ v.notes }}</p> }
            </div>
          }
          @if (canEdit()) {
            <button type="button" class="au-btn au-btn--ghost au-btn--sm au-mt-2" [disabled]="busy()" (click)="duplicate(preset)">{{ 'Duplicar este prompt' | t }}</button>
          }
        </section>
      }

      @if (editing(); as e) {
        <section aria-labelledby="sp-edit-title" class="au-panel au-panel--padded">
          <h4 id="sp-edit-title" class="au-panel__title">{{ e.label | t }}</h4>
          <app-prompt-version-editor [surface]="surface()" [siteId]="siteId()" [initial]="e.start"
            [saveLabel]="e.versionId ? 'Guardar borrador' : 'Guardar como versión nueva'"
            (save)="save($event)" (cancel)="close()" (dirtyChange)="dirtyChange.emit($event)" />
        </section>
      }

      @if (presets().length) {
        <app-prompt-assignments [surface]="surface()" [presets]="presets()" [siteId]="siteId()" [campaigns]="campaigns()" [canEdit]="canEdit()" (changed)="changed.emit()" />
      }

      <details>
        <summary>{{ 'Texto predeterminado de Auctorio' | t }}</summary>
        <pre class="au-muted" style="white-space: pre-wrap; margin-top: 8px">{{ surface().userTemplate }}</pre>
      </details>
    }
  `,
})
export class PromptSurfacePanelComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  readonly surface = input.required<SocialSurface>();
  readonly parentLabel = input<string | null>(null);
  readonly presets = input.required<readonly LibraryPreset[]>();
  readonly siteId = input.required<string>();
  readonly campaigns = input<readonly SocialCampaign[]>([]);
  readonly canEdit = input(false);
  /** The library changed on the server: reload it. */
  readonly changed = output<void>();
  readonly dirtyChange = output<boolean>();

  readonly statusLabels = VERSION_STATUS_LABELS;
  readonly tones = VERSION_STATUS_TONES;
  readonly busy = signal(false);
  readonly editing = signal<Editing | null>(null);

  constructor() {
    // Another surface shows another set of versions: whatever was open belongs to the previous one.
    effect(() => { this.surface(); this.editing.set(null); this.dirtyChange.emit(false); });
  }

  private draftOf(v: LibraryVersion): VersionDraft { return { systemTemplate: v.systemTemplate ?? '', userTemplate: v.userTemplate, notes: v.notes ?? '' }; }

  edit(preset: LibraryPreset, v: LibraryVersion): void {
    const draft = v.status === 'draft';
    this.editing.set({ presetId: preset.id, versionId: draft ? v.id : null, start: this.draftOf(v), label: draft ? tr('Editar la versión {n}', { n: v.versionNumber }) : tr('Nueva versión a partir de la {n}', { n: v.versionNumber }) });
  }
  close(): void { this.editing.set(null); this.dirtyChange.emit(false); }

  private run(request: { subscribe: (o: { next: () => void; error: (e: unknown) => void }) => unknown }, done: string, fail: string, after?: () => void): void {
    this.busy.set(true);
    request.subscribe({
      next: () => { this.busy.set(false); this.toast.success(done); after?.(); this.changed.emit(); },
      error: (e) => { this.busy.set(false); this.toast.error(apiErrorMessage(e, fail)); },
    });
  }

  create(): void {
    const s = this.surface();
    this.run(this.api.createPrompt({ name: tr(s.label), surface: s.id, scope: 'global', systemTemplate: s.systemTemplate || null, userTemplate: s.userTemplate }), tr('Versión creada como borrador.'), tr('No se pudo crear la versión.'));
  }

  save(draft: VersionDraft): void {
    const e = this.editing();
    if (!e) return;
    const body = { systemTemplate: draft.systemTemplate || null, userTemplate: draft.userTemplate, notes: draft.notes || null };
    const request = e.versionId ? this.api.updatePromptVersion(e.presetId, e.versionId, body) : this.api.createPromptVersion(e.presetId, body);
    this.run(request, tr('Guardado como borrador. Aún no se usa: publícalo para activarlo.'), tr('No se pudo guardar.'), () => this.close());
  }

  async publish(preset: LibraryPreset, v: LibraryVersion): Promise<void> {
    const ok = await this.confirm.confirm({ title: tr('Publicar la versión {n}', { n: v.versionNumber }), message: tr('Una versión publicada ya no se puede editar y se puede asignar. Para cambiarla se crea otra.'), confirmLabel: tr('Publicar') });
    if (ok) this.run(this.api.approvePromptVersion(preset.id, v.id), tr('Versión publicada.'), tr('No se pudo publicar.'));
  }

  async retire(preset: LibraryPreset, v: LibraryVersion): Promise<void> {
    const ok = await this.confirm.confirm({ title: tr('Retirar la versión {n}', { n: v.versionNumber }), message: tr('Deja de usarse donde estaba asignada y se aplica lo siguiente más concreto o el texto predeterminado.'), confirmLabel: tr('Retirar'), danger: true });
    if (ok) this.run(this.api.updatePromptVersion(preset.id, v.id, { status: 'deprecated' as PromptVersionStatus }), tr('Versión retirada.'), tr('No se pudo retirar.'));
  }

  restore(preset: LibraryPreset, v: LibraryVersion): void {
    this.run(this.api.restorePromptVersion(preset.id, v.id), tr('Se creó una versión nueva con este texto.'), tr('No se pudo restaurar.'));
  }

  duplicate(preset: LibraryPreset): void {
    this.run(this.api.duplicatePrompt(preset.id), tr('Prompt duplicado.'), tr('No se pudo duplicar.'));
  }
}
