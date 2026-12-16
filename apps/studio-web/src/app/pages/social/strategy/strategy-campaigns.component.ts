import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { apiErrorMessage } from '../../../services/api-error';
import { CHANNEL_LABELS } from '../../../components/social/social-labels';
import { SOCIAL_CHANNELS } from '../../../components/social/social-channel';
import type { CampaignInput, CampaignKind, SocialCampaign, SocialChannel } from '../../../models/social-engine.models';
import { ConfirmService } from '../../../services/confirm.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { parseLines } from './strategy-model';

type Form = { id: string | null; name: string; description: string; kind: CampaignKind; priority: number; topics: string; url: string; channels: SocialChannel[]; startAt: string; endAt: string; status: string };

const KINDS: ReadonlyArray<readonly [CampaignKind, string]> = [['campaign', 'Campaña'], ['seasonal', 'De temporada'], ['series', 'Serie'], ['promotion', 'Promoción']];
const STATUSES: ReadonlyArray<readonly [string, string]> = [['draft', 'Borrador'], ['active', 'Activa'], ['paused', 'En pausa'], ['completed', 'Terminada']];
const FIELD_ERRORS: Record<string, string> = {
  name: 'Escribe un nombre de hasta 120 caracteres.',
  description: 'La descripción es demasiado larga.',
  startAt: 'La fecha de inicio no es válida.',
  endAt: 'La fecha de fin no puede ser anterior a la de inicio.',
  status: 'Elige un estado de la lista.',
  url: 'La dirección debe empezar por http:// o https://.',
  priority: 'La prioridad es un número entero de 0 a 100.',
  topics: 'Revisa los temas: hasta 50, cada uno de hasta 200 caracteres.',
  channels: 'Revisa las redes elegidas.',
  kind: 'Elige un tipo de la lista.',
};
const EMPTY: Form = { id: null, name: '', description: '', kind: 'campaign', priority: 50, topics: '', url: '', channels: [], startAt: '', endAt: '', status: 'active' };

const toDay = (iso: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Campaigns of the site: what each one covers and when. Each can have a strategy of its own. */
@Component({
  selector: 'app-strategy-campaigns',
  standalone: true,
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="sc__bar">
      <p class="au-muted">{{ 'Una campaña empuja ciertos temas durante unas fechas, y puede tener su propia estrategia.' | t }}</p>
      @if (canEdit() && !form()) { <button type="button" class="au-btn au-btn--primary" (click)="open(null)">{{ 'Nueva campaña' | t }}</button> }
    </div>

    @if (form(); as f) {
      <form class="sc__form" (submit)="$event.preventDefault(); save()" [attr.aria-label]="(f.id ? 'Editar campaña' : 'Nueva campaña') | t">
        <h3 class="sc__h">{{ (f.id ? 'Editar campaña' : 'Nueva campaña') | t }}</h3>
        <div class="au-field" [class.is-bad]="fieldError() === 'name'">
          <label class="au-field__label" for="cmp-name">{{ 'Nombre' | t }}</label>
          <input id="cmp-name" class="au-input" maxlength="120" required [value]="f.name" (input)="set({ name: $any($event.target).value })" />
          @if (fieldError() === 'name') { <p class="au-field__hint sc__err" role="alert">{{ errors['name'] | t }}</p> }
        </div>
        <div class="au-field">
          <label class="au-field__label" for="cmp-desc">{{ 'Descripción' | t }}</label>
          <textarea id="cmp-desc" class="au-textarea" rows="2" maxlength="1000" [value]="f.description" (input)="set({ description: $any($event.target).value })"></textarea>
          @if (fieldError() === 'description') { <p class="au-field__hint sc__err" role="alert">{{ errors['description'] | t }}</p> }
        </div>
        <div class="sc__row">
          <div class="au-field">
            <label class="au-field__label" for="cmp-start">{{ 'Empieza' | t }}</label>
            <input id="cmp-start" class="au-input" type="date" [value]="f.startAt" (change)="set({ startAt: $any($event.target).value })" />
            @if (fieldError() === 'startAt') { <p class="au-field__hint sc__err" role="alert">{{ errors['startAt'] | t }}</p> }
          </div>
          <div class="au-field">
            <label class="au-field__label" for="cmp-end">{{ 'Termina' | t }}</label>
            <input id="cmp-end" class="au-input" type="date" [value]="f.endAt" (change)="set({ endAt: $any($event.target).value })" />
            @if (fieldError() === 'endAt') { <p class="au-field__hint sc__err" role="alert">{{ errors['endAt'] | t }}</p> }
          </div>
          <div class="au-field">
            <label class="au-field__label" for="cmp-status">{{ 'Estado' | t }}</label>
            <select id="cmp-status" class="au-select" (change)="set({ status: $any($event.target).value })">
              @for (s of statuses; track s[0]) { <option [value]="s[0]" [selected]="s[0] === f.status">{{ s[1] | t }}</option> }
            </select>
          </div>
        </div>
        <details>
          <summary>{{ 'Más opciones' | t }}</summary>
          <div class="sc__more">
            <div class="au-field">
              <label class="au-field__label" for="cmp-kind">{{ 'Tipo' | t }}</label>
              <select id="cmp-kind" class="au-select" (change)="set({ kind: $any($event.target).value })">
                @for (k of kinds; track k[0]) { <option [value]="k[0]" [selected]="k[0] === f.kind">{{ k[1] | t }}</option> }
              </select>
            </div>
            <div class="au-field">
              <label class="au-field__label" for="cmp-prio">{{ 'Prioridad (0 a 100)' | t }}</label>
              <input id="cmp-prio" class="au-input" type="number" min="0" max="100" [value]="f.priority" (change)="set({ priority: +$any($event.target).value })" />
              @if (fieldError() === 'priority') { <p class="au-field__hint sc__err" role="alert">{{ errors['priority'] | t }}</p> }
            </div>
            <div class="au-field">
              <label class="au-field__label" for="cmp-topics">{{ 'Temas que empuja (uno por línea)' | t }}</label>
              <textarea id="cmp-topics" class="au-textarea" rows="3" [value]="f.topics" (input)="set({ topics: $any($event.target).value })"></textarea>
              @if (fieldError() === 'topics') { <p class="au-field__hint sc__err" role="alert">{{ errors['topics'] | t }}</p> }
            </div>
            <div class="au-field">
              <label class="au-field__label" for="cmp-url">{{ 'Enlace de la campaña (opcional)' | t }}</label>
              <input id="cmp-url" class="au-input" type="url" [value]="f.url" (input)="set({ url: $any($event.target).value })" />
              @if (fieldError() === 'url') { <p class="au-field__hint sc__err" role="alert">{{ errors['url'] | t }}</p> }
            </div>
            <div role="group" aria-labelledby="cmp-ch">
              <span class="au-field__label" id="cmp-ch">{{ 'Redes que cubre (ninguna marcada: todas)' | t }}</span>
              @for (channel of channels; track channel) {
                <label class="au-checkbox"><input type="checkbox" [checked]="f.channels.includes(channel)" (change)="toggleChannel(channel)" /><span>{{ labels[channel] | t }}</span></label>
              }
              @if (fieldError() === 'channels') { <p class="au-field__hint sc__err" role="alert">{{ errors['channels'] | t }}</p> }
            </div>
          </div>
        </details>
        @if (fieldError() === 'status' || fieldError() === 'kind') { <p class="au-field__hint sc__err" role="alert">{{ errors[fieldError()!] | t }}</p> }
        <div class="sc__actions">
          <button type="submit" class="au-btn au-btn--primary" [disabled]="saving()">{{ (saving() ? 'Guardando…' : 'Guardar campaña') | t }}</button>
          <button type="button" class="au-btn au-btn--ghost" (click)="close()">{{ 'Cancelar' | t }}</button>
        </div>
      </form>
    }

    @if (loading()) {
      <div class="au-skeleton" style="height: 72px"></div>
    } @else if (loadError()) {
      <div class="au-banner au-banner--error" role="alert">{{ 'No se pudieron cargar las campañas.' | t }}</div>
    } @else if (!campaigns().length) {
      <p class="au-empty-note">{{ 'Todavía no hay campañas.' | t }}</p>
    } @else {
      <ul class="sc__list">
        @for (item of campaigns(); track item.id) {
          <li class="sc__item">
            <div>
              <p class="sc__name">{{ item.name }} <span class="au-badge au-badge--outline">{{ statusLabel(item.status) | t }}</span></p>
              <p class="au-muted">{{ kindLabel(item) | t }} · {{ range(item) }}</p>
            </div>
            <div class="sc__actions">
              <button type="button" class="au-btn au-btn--secondary au-btn--sm" (click)="openStrategy.emit(item.id)">{{ 'Su estrategia' | t }}</button>
              @if (canEdit()) {
                <button type="button" class="au-btn au-btn--ghost au-btn--sm" [disabled]="!!form()" (click)="open(item)">{{ 'Editar' | t }}</button>
                <button type="button" class="au-btn au-btn--danger-ghost au-btn--sm" (click)="remove(item)">{{ 'Eliminar' | t }}</button>
              }
            </div>
          </li>
        }
      </ul>
    }
  `,
  styles: [`
    .sc__bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: var(--au-s3, 12px); }
    .sc__bar p, .sc__item p { margin: 0; }
    .sc__h { margin: 0 0 var(--au-s3, 12px); font-size: var(--au-fs-body); font-weight: 600; }
    .sc__form { display: grid; gap: var(--au-s3, 12px); max-width: 640px; padding-bottom: var(--au-s4, 20px); margin-bottom: var(--au-s4, 20px); border-bottom: 1px solid var(--au-border); }
    .sc__row { display: flex; flex-wrap: wrap; gap: 12px; }
    .sc__row > .au-field { flex: 1 1 150px; }
    .sc__more { display: grid; gap: var(--au-s3, 12px); padding-top: var(--au-s3, 12px); }
    .sc__list { list-style: none; margin: 0; padding: 0; }
    .sc__item { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; padding: 10px 0; border-bottom: 1px solid var(--au-border); }
    .sc__name { font-weight: 550; }
    .sc__actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .sc__err { color: var(--au-danger); margin: 0; }
    .is-bad .au-input, .is-bad .au-textarea { border-color: var(--au-danger); }
  `],
})
export class StrategyCampaignsComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  readonly siteId = input<string | null>(null);
  readonly campaigns = input.required<readonly SocialCampaign[]>();
  readonly loading = input(false);
  readonly loadError = input(false);
  readonly canEdit = input(false);
  /** The list changed: the page loads it again. */
  readonly changed = output<void>();
  readonly openStrategy = output<string>();
  readonly dirtyChange = output<boolean>();

  readonly form = signal<Form | null>(null);
  private readonly initial = signal('');
  readonly saving = signal(false);
  readonly fieldError = signal<string | null>(null);
  readonly dirty = computed(() => !!this.form() && JSON.stringify(this.form()) !== this.initial());

  readonly kinds = KINDS;
  readonly statuses = STATUSES;
  readonly errors = FIELD_ERRORS;
  readonly channels = SOCIAL_CHANNELS;
  readonly labels = CHANNEL_LABELS;

  constructor() {
    effect(() => this.dirtyChange.emit(this.dirty()));
  }

  statusLabel = (status: string) => STATUSES.find((s) => s[0] === status)?.[1] ?? status;
  kindLabel = (item: SocialCampaign) => KINDS.find((k) => k[0] === item.meta.kind)?.[1] ?? item.meta.kind;
  range(item: SocialCampaign): string {
    const from = item.startAt ? new Date(item.startAt).toLocaleDateString() : '';
    const to = item.endAt ? new Date(item.endAt).toLocaleDateString() : '';
    return from || to ? `${from || '…'} – ${to || '…'}` : tr('Sin fechas');
  }

  open(item: SocialCampaign | null) {
    const next: Form = item
      ? { id: item.id, name: item.name, description: item.description ?? '', kind: item.meta.kind, priority: item.meta.priority, topics: item.meta.topics.join('\n'), url: item.meta.url ?? '', channels: [...item.meta.channels], startAt: toDay(item.startAt), endAt: toDay(item.endAt), status: item.status }
      : { ...EMPTY, channels: [] };
    this.fieldError.set(null);
    this.initial.set(JSON.stringify(next));
    this.form.set(next);
  }
  close() {
    this.form.set(null);
    this.fieldError.set(null);
  }
  set(change: Partial<Form>) {
    this.form.update((f) => (f ? { ...f, ...change } : f));
  }
  toggleChannel(channel: SocialChannel) {
    const f = this.form();
    if (f) this.set({ channels: f.channels.includes(channel) ? f.channels.filter((c) => c !== channel) : [...f.channels, channel] });
  }

  private payload(f: Form): CampaignInput {
    return {
      name: f.name,
      description: f.description.trim() || null,
      startAt: f.startAt ? new Date(`${f.startAt}T00:00:00`).toISOString() : null,
      endAt: f.endAt ? new Date(`${f.endAt}T23:59:59`).toISOString() : null,
      status: f.status,
      meta: { kind: f.kind, priority: f.priority, topics: parseLines(f.topics), channels: f.channels, ...(f.url.trim() ? { url: f.url.trim() } : {}) },
    };
  }

  save() {
    const f = this.form();
    const siteId = this.siteId();
    if (!f || !siteId || this.saving()) return;
    this.saving.set(true);
    this.fieldError.set(null);
    const request = f.id ? this.api.updateCampaign(f.id, this.payload(f)) : this.api.createCampaign(siteId, this.payload(f));
    request.subscribe({
      next: () => { this.saving.set(false); this.close(); this.toast.success(tr('Campaña guardada.')); this.changed.emit(); },
      error: (error) => {
        this.saving.set(false);
        const path = /^invalid_campaign: (?:meta\.)?(\w+)/.exec(apiErrorMessage(error, ''))?.[1];
        if (path && FIELD_ERRORS[path]) this.fieldError.set(path);
        else this.toast.error(tr('No se pudo guardar la campaña. Inténtalo de nuevo.'));
      },
    });
  }

  async remove(item: SocialCampaign) {
    const ok = await this.confirm.confirm({
      title: tr('Eliminar campaña'),
      message: tr('Se eliminará la campaña «{name}». Esta acción no se puede deshacer.', { name: item.name }),
      confirmLabel: tr('Eliminar'), cancelLabel: tr('Cancelar'), danger: true,
    });
    if (!ok) return;
    this.api.deleteCampaign(item.id).subscribe({
      next: () => { this.toast.success(tr('Campaña eliminada.')); this.changed.emit(); },
      error: () => this.toast.error(tr('No se pudo eliminar la campaña.')),
    });
  }
}
