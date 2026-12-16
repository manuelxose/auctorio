import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { forkJoin } from 'rxjs';
import { SOCIAL_CHANNELS } from '../../../components/social/social-channel';
import type { PromptPreview, SocialSurface } from '../../../models/social-engine.models';
import type { SiteSocialPost } from '../../../models/studio.models';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { ConfirmService } from '../../../services/confirm.service';
import { apiErrorMessage } from '../../../services/api-error';
import { StudioApiService } from '../../../services/studio-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { insertVariable } from './prompts-model';

export type VersionDraft = { systemTemplate: string; userTemplate: string; notes: string };

/** Text of one version: template fields, variables to insert, free preview and an optional paid test. */
@Component({
  selector: 'app-prompt-version-editor',
  standalone: true,
  imports: [FormsModule, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: grid; gap: var(--au-s3, 12px); }
    .ed__vars { display: flex; flex-wrap: wrap; gap: 6px; }
    .ed__actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .ed__out { margin: 0; padding: 8px; max-height: 280px; overflow: auto; white-space: pre-wrap; word-break: break-word; font-size: var(--au-fs-caption); border: 1px solid var(--au-border); border-radius: var(--au-r-sm); background: var(--au-surface-2); }
    .ed__problems { margin: 0; padding-left: 18px; font-size: var(--au-fs-body-sm); }
    .ed textarea { font-family: ui-monospace, monospace; }
  `],
  template: `
    <div class="ed au-field">
      <label class="au-field__label" for="ed-user">{{ 'Lo que se le pide a la IA' | t }}</label>
      <textarea #userBox id="ed-user" class="au-textarea" rows="9" [ngModel]="draft().userTemplate" (ngModelChange)="patch({ userTemplate: $event })" (focus)="focused.set('user')"></textarea>
    </div>
    <div class="au-field">
      <label class="au-field__label" for="ed-system">{{ 'Papel y tono de la IA (opcional)' | t }}</label>
      <textarea #systemBox id="ed-system" class="au-textarea" rows="4" [ngModel]="draft().systemTemplate" (ngModelChange)="patch({ systemTemplate: $event })" (focus)="focused.set('system')"></textarea>
    </div>
    <div>
      <p class="au-field__label">{{ 'Datos que puedes insertar' | t }}</p>
      <div class="ed__vars">
        @for (variable of surface().variables; track variable.name) {
          <button type="button" class="au-btn au-btn--secondary au-btn--sm" (click)="insert(variable.name)"
            [attr.title]="variable.description | t">
            {{ token(variable.name) }}@if (variable.required) { <span class="au-muted"> · {{ 'obligatoria' | t }}</span> }
          </button>
        }
      </div>
      <details class="au-mt-2">
        <summary>{{ 'Qué significa cada dato' | t }}</summary>
        <ul class="au-muted ed__problems">
          @for (variable of surface().variables; track variable.name) {
            <li><code>{{ token(variable.name) }}</code>: {{ variable.description | t }}@if (variable.untrusted) { ({{ 'viene de fuera: se trata como dato, nunca como instrucción' | t }}) }</li>
          }
        </ul>
      </details>
    </div>
    <div class="au-field">
      <label class="au-field__label" for="ed-notes">{{ 'Nota sobre este cambio (opcional)' | t }}</label>
      <input id="ed-notes" class="au-input" maxlength="300" [ngModel]="draft().notes" (ngModelChange)="patch({ notes: $event })" />
    </div>
    <div class="ed__actions">
      <button type="button" class="au-btn au-btn--primary" [disabled]="!canSave()" (click)="save.emit(draft())">{{ saveLabel() | t }}</button>
      <button type="button" class="au-btn au-btn--ghost" (click)="useDefault()">{{ 'Volver al texto predeterminado' | t }}</button>
      <button type="button" class="au-btn au-btn--ghost" (click)="cancel.emit()">{{ 'Cancelar' | t }}</button>
    </div>

    <section aria-labelledby="ed-preview-title" class="au-mt-2">
      <h4 id="ed-preview-title" class="au-panel__title">{{ 'Ver el resultado antes de publicar' | t }}</h4>
      <div class="au-field">
        <label class="au-field__label" for="ed-post">{{ 'Datos con los que probar' | t }}</label>
        <select id="ed-post" class="au-select" [ngModel]="postId()" (ngModelChange)="postId.set($event)" (focus)="loadPosts()">
          <option value="">{{ 'Datos de ejemplo' | t }}</option>
          @for (post of posts(); track post.id) { <option [value]="post.id">{{ post.title || post.body.slice(0, 60) }}</option> }
        </select>
        <span class="au-field__hint">{{ 'Sin coste: solo monta el texto final, no llama a la IA.' | t }}</span>
      </div>
      <div class="ed__actions">
        <button type="button" class="au-btn au-btn--secondary" [disabled]="busy()" (click)="preview(false)">{{ 'Comprobar y ver el texto final' | t }}</button>
        <button type="button" class="au-btn au-btn--secondary" [disabled]="busy() || !canRun()" (click)="runTest()">{{ 'Probar con la IA' | t }}</button>
      </div>
      @if (!canRun()) {
        <p class="au-hint">{{ surface().kind === 'fragment' ? 'Esta pieza no hace una llamada propia: se prueba desde la pieza que la contiene.' : 'Esta pieza no se puede probar con la IA.' | t }}</p>
      } @else {
        <p class="au-hint">{{ 'Probar con la IA hace una llamada de pago y se descuenta del presupuesto. El coste no se conoce de antemano y no se guarda nada.' | t }}</p>
      }
      @if (busy()) { <p class="au-muted" role="status">{{ 'Trabajando…' | t }}</p> }
      @if (error()) { <p class="au-banner au-banner--error" role="alert">{{ error() }}</p> }
      @if (result(); as r) {
        @if (r.problems.length) {
          <div class="au-banner au-banner--warning" role="alert">
            <ul class="ed__problems">@for (p of r.problems; track p) { <li>{{ p | t }}</li> }</ul>
          </div>
        } @else if (!r.output) {
          <p class="au-banner au-banner--success" role="status">{{ 'La plantilla es válida.' | t }}</p>
        }
        @if (r.output) {
          <p class="au-field__label">{{ 'Respuesta de la IA' | t }}</p>
          <pre class="ed__out">{{ pretty(r.output) }}</pre>
        }
        <p class="au-field__label">{{ 'Instrucciones finales (lo que añade Auctorio al final no se puede editar)' | t }}</p>
        <pre class="ed__out">{{ r.systemPrompt }}</pre>
        <pre class="ed__out">{{ r.userPrompt }}</pre>
      }
    </section>
  `,
})
export class PromptVersionEditorComponent {
  private readonly engine = inject(SocialEngineApiService);
  private readonly studio = inject(StudioApiService);
  private readonly confirm = inject(ConfirmService);

  readonly surface = input.required<SocialSurface>();
  readonly siteId = input.required<string>();
  /** Where the editor starts; a new value (another version) resets it. */
  readonly initial = input.required<VersionDraft>();
  readonly saveLabel = input('Guardar borrador');
  readonly save = output<VersionDraft>();
  readonly cancel = output<void>();
  readonly dirtyChange = output<boolean>();

  readonly draft = signal<VersionDraft>({ systemTemplate: '', userTemplate: '', notes: '' });
  readonly dirty = computed(() => {
    const a = this.draft();
    const b = this.initial();
    return a.systemTemplate !== b.systemTemplate || a.userTemplate !== b.userTemplate || a.notes !== b.notes;
  });
  readonly canSave = computed(() => this.draft().userTemplate.trim().length > 0 && this.dirty());
  readonly canRun = computed(() => this.surface().kind === 'call' && this.surface().available);

  readonly focused = signal<'user' | 'system'>('user');
  readonly postId = signal('');
  readonly posts = signal<SiteSocialPost[]>([]);
  private postsLoaded = false;
  readonly busy = signal(false);
  readonly error = signal('');
  readonly result = signal<PromptPreview | null>(null);

  private readonly userBox = viewChild<ElementRef<HTMLTextAreaElement>>('userBox');
  private readonly systemBox = viewChild<ElementRef<HTMLTextAreaElement>>('systemBox');

  constructor() {
    effect(() => { this.draft.set({ ...this.initial() }); this.result.set(null); this.error.set(''); });
    effect(() => this.dirtyChange.emit(this.dirty()));
  }

  patch(change: Partial<VersionDraft>): void { this.draft.update((d) => ({ ...d, ...change })); }

  insert(name: string): void {
    const system = this.focused() === 'system';
    const box = (system ? this.systemBox() : this.userBox())?.nativeElement;
    const key = system ? 'systemTemplate' : 'userTemplate';
    const text = this.draft()[key];
    const { text: next, caret } = insertVariable(text, name, box?.selectionStart ?? text.length, box?.selectionEnd ?? text.length);
    this.patch({ [key]: next });
    setTimeout(() => { box?.focus(); box?.setSelectionRange(caret, caret); });
  }

  useDefault(): void {
    this.patch({ userTemplate: this.surface().userTemplate, systemTemplate: this.surface().systemTemplate });
  }

  loadPosts(): void {
    if (this.postsLoaded) return;
    this.postsLoaded = true;
    forkJoin(SOCIAL_CHANNELS.map((channel) => this.studio.listSiteSocial(this.siteId(), channel))).subscribe({
      next: (lists) => this.posts.set(lists.flatMap((list) => list.items)),
      error: () => { this.postsLoaded = false; },
    });
  }

  async runTest(): Promise<void> {
    const ok = await this.confirm.confirm({
      title: tr('Probar con la IA'),
      message: tr('Se hará una llamada a la IA que se paga y se descuenta del presupuesto de este sitio. No se guarda nada. El coste exacto no se conoce de antemano.'),
      confirmLabel: tr('Hacer la llamada'),
    });
    if (ok) this.preview(true);
  }

  preview(run: boolean): void {
    this.busy.set(true);
    this.error.set('');
    const { systemTemplate, userTemplate } = this.draft();
    this.engine.previewPrompt({ siteId: this.siteId(), surface: this.surface().id, systemTemplate: systemTemplate || null, userTemplate, postId: this.postId() || undefined, run }).subscribe({
      next: (result) => { this.result.set(result); this.busy.set(false); },
      error: (e) => { this.error.set(apiErrorMessage(e, 'No se pudo preparar la vista previa.')); this.busy.set(false) },
    });
  }

  token = (name: string) => `{{${name}}}`;
  pretty = (value: unknown) => JSON.stringify(value, null, 2);
}
