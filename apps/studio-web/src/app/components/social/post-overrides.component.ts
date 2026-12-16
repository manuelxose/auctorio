import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, output } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { catchError, map, of, switchMap } from 'rxjs';
import type { SocialChannel, SocialPostOverrides, SocialStrategyConfig } from '../../models/social-engine.models';
import { SocialEngineApiService } from '../../services/social-engine-api.service';
import { TPipe } from '../../services/studio-i18n.service';
import { INTENT_LABELS, OBJECTIVE_LABELS, labelOf } from './social-labels';

export type OverrideKey = 'objective' | 'intent' | 'audience' | 'pillar' | 'cta';
type Choice = { id: string; label: string };
export type OverrideOptions = Record<OverrideKey, Choice[]>;

const KEYS: readonly OverrideKey[] = ['objective', 'intent', 'audience', 'pillar', 'cta'];
const FIELD_LABELS: Record<OverrideKey, string> = {
  objective: 'Objetivo', intent: 'Intención', audience: 'Público', pillar: 'Pilar', cta: 'Llamada a la acción',
};

/** What a person may choose for one post: the objectives, intents, audiences, pillars and calls to action of the strategy. */
export function overrideOptions(config: SocialStrategyConfig | null | undefined): OverrideOptions {
  const objectives = config ? [config.objectives.primary, ...config.objectives.secondary] : [];
  return {
    objective: [...new Set(objectives)].map((id) => ({ id, label: labelOf(OBJECTIVE_LABELS, id) }))
      .concat((config?.objectives.custom ?? []).map(({ id, label }) => ({ id, label }))),
    intent: (config?.intents ?? []).map(({ id, label }) => ({ id, label: INTENT_LABELS[id] ?? label })),
    audience: (config?.audiences ?? []).map(({ id, label }) => ({ id, label })),
    pillar: (config?.pillars ?? []).map(({ id, label }) => ({ id, label })),
    cta: (config?.cta.options ?? []).map((id) => ({ id, label: id })),
  };
}

/** The overrides to save: blank fields are cleared, and what this form does not show (prompt, instructions) is kept. */
export function mergeOverrides(base: SocialPostOverrides, draft: Record<OverrideKey, string>): SocialPostOverrides {
  const next: SocialPostOverrides = { ...base };
  for (const key of KEYS) (next as Record<string, string | null>)[key] = draft[key] || null;
  return next;
}

let nextId = 0;

/** Objective, intent, audience, pillar and call to action of one post, each as "como la estrategia" or a chosen value. */
@Component({
  selector: 'app-post-overrides',
  standalone: true,
  imports: [FormsModule, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="po">
      @for (field of fields(); track field.key) {
        <div class="au-field">
          <label class="au-field__label" [for]="uid + field.key">{{ field.label | t }}</label>
          <select class="au-select" [id]="uid + field.key" [ngModel]="draft()[field.key]" (ngModelChange)="set(field.key, $event)" [disabled]="disabled()">
            <option value="">{{ 'Como la estrategia' | t }}</option>
            @for (choice of field.choices; track choice.id) { <option [value]="choice.id">{{ choice.label | t }}</option> }
          </select>
        </div>
      }
    </div>
    @if (!disabled() && showActions()) {
      <div class="po__actions">
        <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="busy() || !dirty()" (click)="save.emit(draft())">{{ 'Guardar cambios' | t }}</button>
        @if (dirty()) { <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="reset()">{{ 'Descartar' | t }}</button> }
      </div>
    }
  `,
  styles: [`
    .po { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: var(--au-s3, 12px); }
    .po__actions { display: flex; gap: 8px; margin-top: var(--au-s3, 12px); }
  `],
})
export class PostOverridesComponent {
  readonly overrides = input<SocialPostOverrides | null>(null);
  readonly siteId = input.required<string>();
  readonly channel = input.required<SocialChannel>();
  readonly disabled = input(false);
  readonly busy = input(false);
  /** Off when the page around it has its own save button; it then reads the choices from `draftChange`. */
  readonly showActions = input(true);
  /** The five values to save, "" meaning as the strategy says. */
  readonly save = output<Record<OverrideKey, string>>();
  readonly dirtyChange = output<boolean>();
  readonly draftChange = output<Record<OverrideKey, string>>();
  readonly uid = `po-${nextId++}-`;
  private readonly api = inject(SocialEngineApiService);
  /** The choices come from the strategy of the site and channel; without it the selects offer only "como la estrategia". */
  readonly options = toSignal(toObservable(computed(() => [this.siteId(), this.channel()] as const)).pipe(
    switchMap(([siteId, channel]) => this.api.getStrategy(siteId, { channel }).pipe(catchError(() => of(null)))),
    map((view) => overrideOptions(view?.effective.config)),
  ), { initialValue: overrideOptions(null) });

  readonly saved = computed(() => {
    const value = this.overrides();
    return Object.fromEntries(KEYS.map((key) => [key, value?.[key] ?? ''])) as Record<OverrideKey, string>;
  });
  readonly draft = linkedSignal(() => this.saved());
  readonly dirty = computed(() => KEYS.some((key) => this.draft()[key] !== this.saved()[key]));
  readonly fields = computed(() => KEYS.map((key) => {
    const choices = this.options()[key];
    const current = this.draft()[key];
    // A value stored earlier that the strategy no longer lists still shows, so saving does not drop it silently.
    return { key, label: FIELD_LABELS[key], choices: current && !choices.some(({ id }) => id === current) ? [...choices, { id: current, label: current }] : choices };
  }));

  constructor() {
    effect(() => this.dirtyChange.emit(this.dirty()));
    effect(() => this.draftChange.emit(this.draft()));
  }

  set(key: OverrideKey, value: string): void {
    this.draft.update((draft) => ({ ...draft, [key]: value }));
  }

  reset(): void {
    this.draft.set(this.saved());
  }
}
