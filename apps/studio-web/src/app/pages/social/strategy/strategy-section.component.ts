import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { TPipe } from '../../../services/studio-i18n.service';
import { WEEK_DAYS, parseLines, type Field, type StrategyIssue } from './strategy-model';

/** Frame of one strategy section: title, whether it is set at this level or inherited, and the way back to inherited. */
@Component({
  selector: 'app-strategy-section',
  standalone: true,
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="ss" [attr.aria-labelledby]="uid() + 'h'">
      <header class="ss__head">
        <div>
          <h4 class="ss__title" [id]="uid() + 'h'">{{ title() | t }}</h4>
          @if (hint()) { <p class="au-field__hint">{{ hint() | t }}</p> }
        </div>
        <div class="ss__state">
          @if (setHere()) {
            <span class="au-badge au-badge--brand">{{ 'Fijado aquí' | t }}</span>
            @if (!readOnly()) { <button type="button" class="au-btn au-btn--ghost au-btn--sm" (click)="reset.emit()">{{ 'Volver a heredar' | t }}</button> }
          } @else {
            <span class="au-badge au-badge--outline">{{ inherited() | t }}</span>
          }
        </div>
      </header>
      <ng-content />
    </section>
  `,
  styles: [`
    .ss { padding: var(--au-s3, 12px) 0; border-bottom: 1px solid var(--au-border); }
    .ss__head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-bottom: var(--au-s3, 12px); }
    .ss__title { margin: 0; font-size: var(--au-fs-card); font-weight: 600; }
    .ss__state { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  `],
})
export class StrategySectionComponent {
  readonly title = input.required<string>();
  readonly hint = input('');
  readonly setHere = input(false);
  readonly inherited = input('');
  readonly readOnly = input(false);
  readonly uid = input.required<string>();
  readonly reset = output<void>();
}

/** The plain fields of a section, driven by its spec. */
@Component({
  selector: 'app-strategy-fields',
  standalone: true,
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="sf">
      @for (field of fields(); track field.key) {
        <div class="au-field" [class.is-bad]="isBad(field)">
          @switch (field.kind) {
            @case ('bool') {
              <label class="au-checkbox">
                <input type="checkbox" [checked]="read(field) === true" [disabled]="readOnly()" (change)="write(field, $any($event.target).checked)" />
                <span>{{ field.label | t }}</span>
              </label>
            }
            @case ('days') {
              <span class="au-field__label" [id]="uid() + field.key">{{ field.label | t }}</span>
              <div class="sf__days" role="group" [attr.aria-labelledby]="uid() + field.key">
                @for (day of days; track day[0]) {
                  <label class="au-checkbox">
                    <input type="checkbox" [checked]="hasDay(field, day[0])" [disabled]="readOnly()" (change)="toggleDay(field, day[0])" />
                    <span>{{ day[1] | t }}</span>
                  </label>
                }
              </div>
            }
            @default {
              <label class="au-field__label" [for]="uid() + field.key">{{ field.label | t }}</label>
              @switch (field.kind) {
                @case ('area') {
                  <textarea class="au-textarea" rows="3" [id]="uid() + field.key" [value]="read(field) ?? ''" [disabled]="readOnly()" (change)="write(field, $any($event.target).value)"></textarea>
                }
                @case ('list') {
                  <textarea class="au-textarea" rows="3" [id]="uid() + field.key" [value]="asLines(field)" [disabled]="readOnly()" (change)="write(field, lines($any($event.target).value))"></textarea>
                }
                @case ('select') {
                  <select class="au-select" [id]="uid() + field.key" [disabled]="readOnly()" (change)="write(field, $any($event.target).value)">
                    @for (option of field.options; track option[0]) {
                      <option [value]="option[0]" [selected]="read(field) === option[0]">{{ option[1] | t }}</option>
                    }
                  </select>
                }
                @case ('money') {
                  <input class="au-input" type="number" min="0" step="0.5" [id]="uid() + field.key" [value]="read(field) ?? ''" [placeholder]="'Sin límite propio' | t" [disabled]="readOnly()"
                    (change)="write(field, $any($event.target).value === '' ? null : +$any($event.target).value)" />
                }
                @case ('text') {
                  <input class="au-input" [id]="uid() + field.key" [value]="read(field) ?? ''" [disabled]="readOnly()" [attr.list]="field.key === 'timezone' ? uid() + 'zones' : null" (change)="write(field, $any($event.target).value)" />
                  @if (field.key === 'timezone') { <datalist [id]="uid() + 'zones'">@for (zone of zones; track zone) { <option [value]="zone"></option> }</datalist> }
                }
                @default {
                  <input class="au-input" type="number" [attr.min]="field.min" [attr.max]="field.max" [attr.step]="field.step ?? 1" [id]="uid() + field.key" [value]="read(field) ?? ''" [disabled]="readOnly()"
                    (change)="write(field, $any($event.target).value === '' ? null : +$any($event.target).value)" />
                }
              }
            }
          }
          @if (isBad(field)) { <p class="au-field__hint sf__err" role="alert">{{ 'Revisa este campo: el valor no es válido.' | t }}</p> }
        </div>
      }
    </div>
  `,
  styles: [`
    .sf { display: grid; gap: var(--au-s3, 12px); max-width: 720px; }
    .sf__days { display: flex; flex-wrap: wrap; gap: 4px 12px; }
    .sf__err { color: var(--au-danger); margin: 0; }
    .is-bad .au-input, .is-bad .au-textarea, .is-bad .au-select { border-color: var(--au-danger); }
  `],
})
export class StrategyFieldsComponent {
  readonly fields = input.required<readonly Field[]>();
  /** The section's value: an object, or for a section that is a plain list, the list itself. */
  readonly value = input.required<unknown>();
  readonly readOnly = input(false);
  readonly uid = input.required<string>();
  readonly issue = input<StrategyIssue | null>(null);
  readonly valueChange = output<unknown>();
  readonly days = WEEK_DAYS;
  /** Valid IANA zones for the browser; an empty list just means no suggestions. */
  readonly zones: readonly string[] = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  readonly lines = parseLines;

  read = (field: Field): unknown => (field.key ? (this.value() as Record<string, unknown>)[field.key] : this.value());
  asLines = (field: Field) => ((this.read(field) as string[] | undefined) ?? []).join('\n');
  isBad = (field: Field) => !!this.issue() && (!this.issue()!.field || this.issue()!.field === field.key || !field.key);
  write(field: Field, next: unknown) {
    this.valueChange.emit(field.key ? { ...(this.value() as Record<string, unknown>), [field.key]: next } : next);
  }
  hasDay = (field: Field, day: string) => ((this.read(field) as number[]) ?? []).includes(Number(day));
  toggleDay(field: Field, day: string) {
    const current = (this.read(field) as number[]) ?? [];
    const n = Number(day);
    this.write(field, current.includes(n) ? current.filter((d) => d !== n) : [...current, n].sort((a, b) => a - b));
  }
}
