import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { SocialStrategyConfig, SocialStrategyPatch, StrategyProvenance } from '../../../models/social-engine.models';
import { FORMAT_LABELS, INTENT_LABELS, METRIC_LABELS, OBJECTIVE_LABELS, ORIGIN_LABELS } from '../../../components/social/social-labels';
import { TPipe } from '../../../services/studio-i18n.service';
import { ADVANCED_GROUPS, BASIC_SECTIONS, INHERITED_LABELS, SECTION_HINTS, SECTION_SPECS, slugId, titleOf, type SectionKey, type StrategyIssue } from './strategy-model';
import { StrategyFieldsComponent, StrategySectionComponent } from './strategy-section.component';
import { StrategyWeightedComponent, type WeightedItem } from './strategy-weighted.component';

export type SectionEdit = { key: SectionKey; value: unknown };

/** Every field of the strategy: the basic answers first, the rest inside groups that open on demand. */
@Component({
  selector: 'app-strategy-editor',
  standalone: true,
  imports: [NgTemplateOutlet, TPipe, StrategySectionComponent, StrategyFieldsComponent, StrategyWeightedComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h3 class="se__h">{{ 'Lo básico' | t }}</h3>
    @for (key of basic; track key) { <ng-container [ngTemplateOutlet]="block" [ngTemplateOutletContext]="{ $implicit: key }" /> }

    <h3 class="se__h">{{ 'Ajustes avanzados' | t }}</h3>
    @for (group of groups; track group.title) {
      <details class="se__group" [open]="opensFor(group.sections)">
        <summary>{{ group.title | t }}</summary>
        @for (key of group.sections; track key) { <ng-container [ngTemplateOutlet]="block" [ngTemplateOutletContext]="{ $implicit: key }" /> }
      </details>
    }

    <ng-template #block let-key>
      <app-strategy-section [title]="titleOf(key)" [hint]="hintOf(key)" [uid]="uid() + key" [setHere]="key in draft()" [inherited]="inheritedOf(key)" [readOnly]="readOnly()" (reset)="resetSection.emit(key)">
        @if (resets().includes(key)) {
          <p class="au-muted">{{ 'Al guardar, esta sección volverá a usar lo heredado.' | t }} <button type="button" class="au-btn au-btn--ghost au-btn--sm" (click)="undoReset.emit(key)">{{ 'Deshacer' | t }}</button></p>
        } @else {
        @switch (key) {
          @case ('objectives') {
            <div class="se__objectives">
              <div class="au-field">
                <label class="au-field__label" [for]="uid() + 'primary'">{{ 'Objetivo principal' | t }}</label>
                <select class="au-select" [id]="uid() + 'primary'" [disabled]="readOnly()" (change)="setPrimary($any($event.target).value)">
                  @for (option of objectiveOptions(); track option.id) { <option [value]="option.id" [selected]="option.id === config().objectives.primary">{{ option.label | t }}</option> }
                </select>
              </div>
              <div role="group" [attr.aria-label]="'Objetivos secundarios' | t">
                <span class="au-field__label">{{ 'Objetivos secundarios' | t }}</span>
                <div class="se__checks">
                  @for (option of objectiveOptions(); track option.id) {
                    @if (option.id !== config().objectives.primary) {
                      <label class="au-checkbox"><input type="checkbox" [checked]="config().objectives.secondary.includes(option.id)" [disabled]="readOnly()" (change)="toggleSecondary(option.id)" /><span>{{ option.label | t }}</span></label>
                    }
                  }
                </div>
              </div>
              <div>
                <span class="au-field__label">{{ 'Tus propios objetivos' | t }}</span>
                @for (custom of config().objectives.custom; track custom.id; let i = $index) {
                  <div class="se__custom">
                    <div class="au-field">
                      <label class="au-field__label" [for]="uid() + 'c' + i">{{ 'Nombre' | t }}</label>
                      <input class="au-input" [id]="uid() + 'c' + i" [value]="custom.label" [disabled]="readOnly()" maxlength="120" (change)="renameCustom(i, $any($event.target).value)" />
                    </div>
                    <div class="au-field">
                      <label class="au-field__label" [for]="uid() + 'm' + i">{{ 'Se mide por' | t }}</label>
                      <select class="au-select" [id]="uid() + 'm' + i" [disabled]="readOnly()" (change)="setMetric(i, $any($event.target).value)">
                        @for (metric of metrics; track metric[0]) { <option [value]="metric[0]" [selected]="metric[0] === custom.metric">{{ metric[1] | t }}</option> }
                      </select>
                    </div>
                    <button type="button" class="au-btn au-btn--ghost au-btn--sm" [disabled]="readOnly()" (click)="removeCustom(i)">{{ 'Quitar' | t }}</button>
                  </div>
                }
                <button type="button" class="au-btn au-btn--secondary au-btn--sm" [disabled]="readOnly() || config().objectives.custom.length >= 20" (click)="addCustom()">{{ 'Añadir objetivo' | t }}</button>
              </div>
              @if (issueFor('objectives'); as problem) { <p class="au-field__hint se__err" role="alert">{{ (problem.field === 'custom' ? 'Revisa tus objetivos: hay un valor no válido.' : 'Revisa el objetivo elegido: no es válido.') | t }}</p> }
            </div>
          }
          @case ('audiences') { <app-strategy-weighted [uid]="uid() + key" [items]="weighted(key)" [editable]="true" [awareness]="true" [readOnly]="readOnly()" addLabel="Añadir público" [issue]="issueFor(key)" (itemsChange)="edit.emit({ key, value: $event })" /> }
          @case ('pillars') { <app-strategy-weighted [uid]="uid() + key" [items]="weighted(key)" [editable]="true" [withTopics]="true" [readOnly]="readOnly()" addLabel="Añadir tema" [issue]="issueFor(key)" (itemsChange)="edit.emit({ key, value: $event })" /> }
          @case ('intents') { <app-strategy-weighted [uid]="uid() + key" [items]="weighted(key)" [labels]="intentLabels" [editable]="true" [minItems]="1" [readOnly]="readOnly()" addLabel="Añadir intención" [issue]="issueFor(key)" (itemsChange)="edit.emit({ key, value: $event })" /> }
          @case ('funnel') { <app-strategy-weighted [uid]="uid() + key" [items]="weighted(key)" [editable]="true" [readOnly]="readOnly()" addLabel="Añadir fase" [issue]="issueFor(key)" (itemsChange)="edit.emit({ key, value: $event })" /> }
          @case ('formats') { <app-strategy-weighted [uid]="uid() + key" [items]="weighted(key)" [labels]="formatLabels" [readOnly]="readOnly()" [issue]="issueFor(key)" (itemsChange)="edit.emit({ key, value: $event })" /> }
          @case ('origins') { <app-strategy-weighted [uid]="uid() + key" [items]="weighted(key)" [labels]="originLabels" [readOnly]="readOnly()" [issue]="issueFor(key)" (itemsChange)="edit.emit({ key, value: $event })" /> }
          @default {
            <app-strategy-fields [uid]="uid() + key" [fields]="specOf(key)!.fields" [value]="valueOf(key)" [readOnly]="readOnly()" [issue]="issueFor(key)" (valueChange)="edit.emit({ key, value: $event })" />
          }
        }
        }
      </app-strategy-section>
    </ng-template>
  `,
  styles: [`
    .se__h { margin: var(--au-s4, 20px) 0 var(--au-s2, 8px); font-size: var(--au-fs-body); font-weight: 600; }
    .se__group { border-top: 1px solid var(--au-border); padding: var(--au-s2, 8px) 0; }
    .se__group > summary { cursor: pointer; font-weight: 550; padding: 6px 0; }
    .se__objectives { display: grid; gap: var(--au-s3, 12px); max-width: 560px; }
    .se__checks { display: flex; flex-wrap: wrap; gap: 4px 16px; }
    .se__custom { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; margin-bottom: 8px; }
    .se__custom > .au-field { flex: 1 1 160px; }
    .se__err { color: var(--au-danger); margin: 0; }
  `],
})
export class StrategyEditorComponent {
  /** What the strategy is here, with whatever is inherited filled in. */
  readonly config = input.required<SocialStrategyConfig>();
  readonly provenance = input.required<Record<keyof SocialStrategyConfig, StrategyProvenance>>();
  /** The sections set at this level, with the edits not saved yet. */
  readonly draft = input.required<SocialStrategyPatch>();
  readonly issue = input<StrategyIssue | null>(null);
  readonly readOnly = input(false);
  /** Sections set back to inherited that are not saved yet. */
  readonly resets = input<readonly SectionKey[]>([]);
  readonly uid = input('st-');
  readonly edit = output<SectionEdit>();
  readonly resetSection = output<SectionKey>();
  readonly undoReset = output<SectionKey>();

  readonly basic = BASIC_SECTIONS;
  readonly groups = ADVANCED_GROUPS;
  readonly titleOf = titleOf;
  readonly intentLabels = INTENT_LABELS;
  readonly formatLabels = FORMAT_LABELS;
  readonly originLabels = ORIGIN_LABELS;
  readonly metrics = Object.entries(METRIC_LABELS);

  specOf = (key: SectionKey) => SECTION_SPECS[key];
  hintOf = (key: SectionKey) => SECTION_SPECS[key]?.hint ?? SECTION_HINTS[key] ?? '';
  inheritedOf = (key: SectionKey) => (this.resets().includes(key) ? 'Volverá a heredar al guardar' : INHERITED_LABELS[this.provenance()[key]]);
  valueOf = (key: SectionKey): unknown => this.config()[key];
  weighted = (key: SectionKey) => this.config()[key] as unknown as WeightedItem[];
  issueFor = (key: SectionKey) => (this.issue()?.section === key ? this.issue() : null);
  opensFor = (keys: readonly SectionKey[]) => keys.some((key) => this.issue()?.section === key);

  objectiveOptions = () => [
    ...Object.entries(OBJECTIVE_LABELS).map(([id, label]) => ({ id, label })),
    ...this.config().objectives.custom.map(({ id, label }) => ({ id, label })),
  ];

  private setObjectives(change: Partial<SocialStrategyConfig['objectives']>) {
    this.edit.emit({ key: 'objectives', value: { ...this.config().objectives, ...change } });
  }
  setPrimary(id: string) {
    const { secondary } = this.config().objectives;
    this.setObjectives({ primary: id, secondary: secondary.filter((entry) => entry !== id) });
  }
  toggleSecondary(id: string) {
    const { secondary } = this.config().objectives;
    this.setObjectives({ secondary: secondary.includes(id) ? secondary.filter((entry) => entry !== id) : [...secondary, id] });
  }
  private setCustom(custom: SocialStrategyConfig['objectives']['custom'], extra: Partial<SocialStrategyConfig['objectives']> = {}) {
    this.setObjectives({ custom, ...extra });
  }
  addCustom() {
    const { custom } = this.config().objectives;
    this.setCustom([...custom, { id: slugId('nuevo', custom.map((entry) => entry.id)), label: '', metric: 'engagement_rate' }]);
  }
  renameCustom(index: number, label: string) {
    const { custom } = this.config().objectives;
    const entry = custom[index];
    const id = /^nuevo(-\d+)?$/.test(entry.id) && label.trim() ? slugId(label, [...Object.keys(OBJECTIVE_LABELS), ...custom.filter((_, i) => i !== index).map((other) => other.id)]) : entry.id;
    this.setCustom(custom.map((other, i) => (i === index ? { ...other, id, label } : other)));
  }
  setMetric(index: number, metric: string) {
    this.setCustom(this.config().objectives.custom.map((entry, i) => (i === index ? { ...entry, metric } : entry)));
  }
  /** A removed objective can no longer be the main or a secondary one. */
  removeCustom(index: number) {
    const { custom, primary, secondary } = this.config().objectives;
    const gone = custom[index].id;
    this.setCustom(custom.filter((_, i) => i !== index), { primary: primary === gone ? 'traffic' : primary, secondary: secondary.filter((entry) => entry !== gone) });
  }
}
