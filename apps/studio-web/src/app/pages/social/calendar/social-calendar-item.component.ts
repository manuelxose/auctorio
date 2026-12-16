import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { Observable } from 'rxjs';
import { localDate, localTime, zonedToUtc } from '../../../components/planning/planning-utils';
import { PostDialogComponent } from '../../../components/social/post-dialog.component';
import { socialErrorMessage } from '../../../components/social/post-errors';
import { PostOverridesComponent, mergeOverrides, type OverrideKey } from '../../../components/social/post-overrides.component';
import { CHANNEL_LABELS, FORMAT_LABELS, INTENT_LABELS, OBJECTIVE_LABELS, ORIGIN_LABELS, labelOf } from '../../../components/social/social-labels';
import type { PlanItemPatch, SocialCalendarItem, SocialPostOverrides } from '../../../models/social-engine.models';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { CALENDAR_STATE_LABELS, CALENDAR_STATE_TONES, calendarState } from './social-calendar';

/** The keys of `value` that hold something, so a stored `null` does not hide the dimension under it. */
const definedOnly = (value: SocialPostOverrides | null): Record<string, unknown> => Object.fromEntries(Object.entries(value ?? {}).filter(([, v]) => v !== null && v !== undefined));

/** One calendar entry: why it was chosen and its choices; a plan item that has not started can be edited or skipped. */
@Component({
  selector: 'app-social-calendar-item',
  standalone: true,
  imports: [FormsModule, RouterLink, TPipe, PostDialogComponent, PostOverridesComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-post-dialog #dialog heading="Detalle de la publicación" [wide]="true" [dirty]="dirty()" (closed)="closed.emit()">
      <p class="ci__meta">
        <span [class]="'au-badge au-badge--' + tone()">{{ stateLabel() | t }}</span>
        @if (item().simulated) { <span class="au-badge au-badge--neutral">{{ 'Simulado' | t }}</span> }
        {{ channelLabel() | t }}
      </p>
      @if (editable()) {
        <div class="au-field">
          <label class="au-field__label" for="ci-topic">{{ 'Tema' | t }}</label>
          <input id="ci-topic" class="au-input" maxlength="280" [ngModel]="topic()" (ngModelChange)="topic.set($event)" />
        </div>
        <div class="ci__when">
          <div class="au-field">
            <label class="au-field__label" for="ci-date">{{ 'Día' | t }}</label>
            <input id="ci-date" type="date" class="au-input" [ngModel]="date()" (ngModelChange)="date.set($event)" />
          </div>
          <div class="au-field">
            <label class="au-field__label" for="ci-time">{{ 'Hora' | t }}</label>
            <input id="ci-time" type="time" class="au-input" [ngModel]="time()" (ngModelChange)="time.set($event)" />
          </div>
        </div>
        <p class="au-hint">{{ 'La hora es la de tu sitio:' | t }} {{ timeZone() }}</p>
      } @else {
        <h4 class="ci__topic">{{ item().title }}</h4>
        <p class="au-hint">{{ whenText() }} · {{ timeZone() }}</p>
      }
      @if (item().dimensions; as d) {
        <dl class="au-kv ci__kv">
          <dt>{{ 'Objetivo' | t }}</dt><dd>{{ label(objectives, d.objective) | t }}</dd>
          <dt>{{ 'Intención' | t }}</dt><dd>{{ label(intents, d.intent) | t }}</dd>
          @if (d.pillar) { <dt>{{ 'Pilar' | t }}</dt><dd>{{ label({}, d.pillar) }}</dd> }
          @if (d.audience) { <dt>{{ 'Público' | t }}</dt><dd>{{ label({}, d.audience) }}</dd> }
          <dt>{{ 'Formato' | t }}</dt><dd>{{ label(formats, d.format) | t }}</dd>
          <dt>{{ 'Origen' | t }}</dt><dd>{{ label(origins, d.origin) | t }}</dd>
        </dl>
      }
      @if (item().reasons.length) {
        <h4 class="ci__sub">{{ 'Por qué se eligió' | t }}</h4>
        <ul class="ci__list">
          @for (reason of item().reasons; track $index) { <li>{{ reason.detail | t }}</li> }
        </ul>
      }
      @if (editable()) {
        <details class="ci__choices">
          <summary>{{ 'Cambiar objetivo, intención, público, pilar o llamada a la acción' | t }}</summary>
          <app-post-overrides [overrides]="overrides()" [siteId]="siteId()" [channel]="item().channel" [showActions]="false"
            (draftChange)="choices.set($event)" (dirtyChange)="choicesDirty.set($event)" />
        </details>
      } @else if (item().postId) {
        <p><a class="au-btn au-btn--secondary au-btn--sm" [routerLink]="['/studio/social']" [queryParams]="{ tab: item().channel, post: item().postId }" (click)="dialog.requestClose(true)">{{ 'Abrir la publicación' | t }}</a></p>
      } @else if (item().kind === 'plan_item' && !canManage()) {
        <p class="au-hint">{{ 'No tienes permiso para cambiar el plan.' | t }}</p>
      }
      @if (asking()) {
        <div class="au-banner au-banner--warning ci__ask" role="alert">
          <p>{{ 'El hueco queda descartado y no se escribirá nada para él.' | t }}</p>
          <div class="ci__buttons">
            <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="asking.set(false)">{{ 'Cancelar' | t }}</button>
            <button class="au-btn au-btn--danger au-btn--sm" type="button" [disabled]="busy()" (click)="skip(dialog)">{{ 'Omitir' | t }}</button>
          </div>
        </div>
      }
      @if (startable()) {
        <p class="au-hint">{{ 'Escribir ahora usa IA y tiene coste: el texto se escribe ya, sin esperar a su hora.' | t }}</p>
      }
      <div class="au-dialog__actions">
        @if (editable()) {
          <button class="au-btn au-btn--danger-ghost au-btn--sm ci__skip" type="button" [disabled]="busy()" (click)="asking.set(true)">{{ 'Omitir esta publicación' | t }}</button>
        }
        <button class="au-btn au-btn--ghost au-btn--sm" type="button" [disabled]="busy()" (click)="dialog.requestClose()">{{ 'Cerrar' | t }}</button>
        @if (startable()) {
          <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="busy() || dirty()" (click)="start(dialog)">{{ 'Escribir ahora' | t }}</button>
        }
        @if (editable()) {
          <button class="au-btn au-btn--primary au-btn--sm" type="button" [disabled]="busy() || !dirty() || !valid()" (click)="save(dialog)">{{ 'Guardar cambios' | t }}</button>
        }
      </div>
    </app-post-dialog>
  `,
  styles: [`
    .ci__meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 12px; font-size: var(--au-fs-body-sm); }
    .ci__when { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; }
    .ci__topic { margin: 0 0 4px; font-size: var(--au-fs-card); font-weight: 500; }
    .ci__kv { margin: 12px 0; }
    .ci__sub { margin: 12px 0 6px; font-size: var(--au-fs-body-sm); font-weight: 600; }
    .ci__list { margin: 0 0 12px; padding-left: 18px; display: grid; gap: 4px; font-size: var(--au-fs-body-sm); }
    .ci__choices { margin: 12px 0; font-size: var(--au-fs-body-sm); }
    .ci__choices summary { cursor: pointer; margin-bottom: 8px; }
    .ci__skip { margin-right: auto; }
    .ci__ask { margin: 12px 0; display: grid; gap: 8px; }
    .ci__ask p { margin: 0; }
    .ci__buttons { display: flex; justify-content: flex-end; gap: 8px; }
  `],
})
export class SocialCalendarItemComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly toast = inject(ToastService);

  readonly item = input.required<SocialCalendarItem>();
  readonly timeZone = input.required<string>();
  readonly siteId = input.required<string>();
  /** Needs projects.manage. */
  readonly canManage = input(false);
  /** The plan changed: the calendar should read it again. */
  readonly changed = output<void>();
  readonly closed = output<void>();
  readonly busy = signal(false);
  /** Shows the question before a plan item is skipped. */
  readonly asking = signal(false);

  readonly objectives = OBJECTIVE_LABELS;
  readonly intents = INTENT_LABELS;
  readonly formats = FORMAT_LABELS as Record<string, string>;
  readonly origins = ORIGIN_LABELS;
  label = labelOf;

  readonly state = computed(() => calendarState(this.item()));
  readonly stateLabel = computed(() => CALENDAR_STATE_LABELS[this.state()]);
  readonly tone = computed(() => CALENDAR_STATE_TONES[this.state()]);
  readonly channelLabel = computed(() => CHANNEL_LABELS[this.item().channel]);
  /** Only a plan item that has no post yet can be edited, and only by someone who manages projects. */
  readonly editable = computed(() => this.canManage() && this.item().kind === 'plan_item' && this.state() === 'planned');
  /** An approved plan item that has no post yet can be written now. */
  readonly startable = computed(() => this.editable() && this.item().status === 'approved' && !!this.item().scheduledFor);
  readonly whenText = computed(() => {
    const at = this.item().scheduledFor;
    return at ? `${localDate(at, this.timeZone())} ${localTime(at, this.timeZone())}` : '';
  });

  readonly topic = linkedSignal(() => this.item().title);
  readonly date = linkedSignal(() => (this.item().scheduledFor ? localDate(this.item().scheduledFor!, this.timeZone()) : ''));
  readonly time = linkedSignal(() => (this.item().scheduledFor ? localTime(this.item().scheduledFor!, this.timeZone()) : ''));
  /** What the entry will use now (its stored choices over its dimensions), as the choices form's starting point. */
  readonly overrides = computed(() => {
    const d = this.item().dimensions;
    return d ? { objective: d.objective, intent: d.intent, audience: d.audience, pillar: d.pillar, cta: d.cta, ...definedOnly(this.item().overrides) } : null;
  });
  readonly choices = signal<Record<OverrideKey, string> | null>(null);
  readonly choicesDirty = signal(false);

  readonly dirty = computed(() => this.editable() && (this.topic() !== this.item().title || this.date() !== this.savedDate() || this.time() !== this.savedTime() || this.choicesDirty()));
  readonly valid = computed(() => !!this.topic().trim() && this.topic().trim().length <= 280 && /^\d{4}-\d{2}-\d{2}$/.test(this.date()) && /^\d{2}:\d{2}$/.test(this.time()));

  private savedDate = () => (this.item().scheduledFor ? localDate(this.item().scheduledFor!, this.timeZone()) : '');
  private savedTime = () => (this.item().scheduledFor ? localTime(this.item().scheduledFor!, this.timeZone()) : '');

  /** Only what changed is sent, so a quick edit of the time does not touch the rest. */
  patch(): PlanItemPatch {
    const patch: PlanItemPatch = {};
    if (this.topic().trim() !== this.item().title) patch.topic = this.topic().trim();
    if (this.date() !== this.savedDate() || this.time() !== this.savedTime()) patch.scheduledFor = zonedToUtc(this.date(), this.time(), this.timeZone()).toISOString();
    if (this.choicesDirty() && this.choices()) patch.overrides = this.mergedOverrides();
    return patch;
  }

  /**
   * The stored overrides (prompt, instructions...) with only the choices the person changed on top: a choice left
   * as the form showed it keeps its stored value, or stays unpinned when there was none.
   */
  private mergedOverrides(): SocialPostOverrides {
    const stored = this.item().overrides ?? {};
    const shown = (this.overrides() ?? {}) as Record<string, string | null | undefined>;
    const draft = this.choices()!;
    const keys = Object.keys(draft) as OverrideKey[];
    return mergeOverrides(stored, Object.fromEntries(keys.map((key) => [key, (draft[key] || '') === (shown[key] ?? '') ? ((stored[key] as string | null | undefined) ?? '') : draft[key]])) as Record<OverrideKey, string>);
  }

  save(dialog: PostDialogComponent): void {
    this.run(this.api.updatePlanItem(this.item().id, this.patch()), 'Cambios guardados.', dialog);
  }

  start(dialog: PostDialogComponent): void {
    this.run(this.api.startPlanItem(this.item().id), 'Se está escribiendo la publicación.', dialog);
  }

  skip(dialog: PostDialogComponent): void {
    this.run(this.api.updatePlanItem(this.item().id, { status: 'rejected' }), 'Publicación omitida.', dialog);
  }

  private run(request: Observable<unknown>, done: string, dialog: PostDialogComponent): void {
    if (this.busy()) return;
    this.busy.set(true);
    request.subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.success(done);
        this.changed.emit();
        dialog.requestClose(true);
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.error(socialErrorMessage(err, 'No se pudo guardar el cambio.'));
      },
    });
  }
}
