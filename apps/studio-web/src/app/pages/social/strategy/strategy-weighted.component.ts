import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { TPipe } from '../../../services/studio-i18n.service';
import { parseLines, shares, slugId, type StrategyIssue } from './strategy-model';

export type WeightedItem = { id: string; label?: string; description?: string; weight: number; topics?: string[]; awareness?: string };

/** A list of options with a weight, shown as the share each one gets. Custom lists can add, rename and remove; fixed ones only change weights. */
@Component({
  selector: 'app-strategy-weighted',
  standalone: true,
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!items().length) { <p class="au-muted">{{ 'Todavía no hay ninguno.' | t }}</p> }
    <ul class="wl">
      @for (item of items(); track item.id; let i = $index) {
        <li class="wl__row" [class.is-bad]="issue()?.index === i">
          <div class="wl__main">
            @if (editable()) {
              <div class="au-field">
                <label class="au-field__label" [for]="uid() + 'n' + i">{{ 'Nombre' | t }}</label>
                <input class="au-input" [id]="uid() + 'n' + i" [value]="item.label ?? ''" [disabled]="readOnly()" maxlength="120" (change)="rename(i, $any($event.target).value)" />
              </div>
            } @else {
              <span class="wl__name">{{ nameOf(item) | t }}</span>
            }
            <div class="au-field wl__weight">
              <label class="au-field__label" [for]="uid() + 'w' + i">{{ 'Peso' | t }}</label>
              <input class="au-input" type="number" min="0" step="0.5" [id]="uid() + 'w' + i" [value]="item.weight" [disabled]="readOnly()" (change)="patch(i, { weight: toWeight($any($event.target).value) })" />
            </div>
            <span class="wl__share" [attr.aria-label]="'Parte del reparto' | t">{{ share()[i] }} %</span>
            @if (editable()) {
              <button type="button" class="au-btn au-btn--ghost au-btn--sm" [disabled]="readOnly() || items().length <= minItems()" (click)="remove(i)">{{ 'Quitar' | t }}</button>
            }
          </div>
          @if (editable()) {
            <div class="au-field">
              <label class="au-field__label" [for]="uid() + 'd' + i">{{ 'Descripción (opcional)' | t }}</label>
              <input class="au-input" [id]="uid() + 'd' + i" [value]="item.description ?? ''" [disabled]="readOnly()" maxlength="500" (change)="patch(i, { description: $any($event.target).value })" />
            </div>
          }
          @if (awareness()) {
            <div class="au-field">
              <label class="au-field__label" [for]="uid() + 'a' + i">{{ 'Qué sabe de ti (opcional)' | t }}</label>
              <input class="au-input" [id]="uid() + 'a' + i" [value]="item.awareness ?? ''" [disabled]="readOnly()" maxlength="200" (change)="patch(i, { awareness: $any($event.target).value })" />
            </div>
          }
          @if (withTopics()) {
            <div class="au-field">
              <label class="au-field__label" [for]="uid() + 't' + i">{{ 'Asuntos que cubre (uno por línea)' | t }}</label>
              <textarea class="au-textarea" rows="3" [id]="uid() + 't' + i" [value]="(item.topics ?? []).join('\\n')" [disabled]="readOnly()" (change)="patch(i, { topics: lines($any($event.target).value) })"></textarea>
            </div>
          }
          @if (issue()?.index === i) { <p class="au-field__hint wl__err" role="alert">{{ 'Revisa este valor: no es válido.' | t }}</p> }
        </li>
      }
    </ul>
    @if (editable()) {
      <button type="button" class="au-btn au-btn--secondary au-btn--sm" [disabled]="readOnly() || items().length >= 50" (click)="add()">{{ addLabel() | t }}</button>
    }
  `,
  styles: [`
    .wl { list-style: none; margin: 0 0 var(--au-s3, 12px); padding: 0; display: grid; gap: var(--au-s3, 12px); }
    .wl__row { display: grid; gap: 8px; padding-bottom: var(--au-s3, 12px); border-bottom: 1px solid var(--au-border); }
    .wl__row.is-bad { border-bottom-color: var(--au-danger); }
    .wl__main { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; }
    .wl__main > .au-field:first-child { flex: 1 1 200px; }
    .wl__name { flex: 1 1 200px; font-size: var(--au-fs-body); }
    .wl__weight { width: 96px; }
    .wl__share { min-width: 48px; text-align: right; color: var(--au-muted); font-variant-numeric: tabular-nums; }
    .wl__err { color: var(--au-danger); margin: 0; }
  `],
})
export class StrategyWeightedComponent {
  readonly items = input.required<readonly WeightedItem[]>();
  readonly labels = input<Readonly<Record<string, string>>>({});
  readonly editable = input(false);
  readonly withTopics = input(false);
  readonly awareness = input(false);
  readonly readOnly = input(false);
  readonly minItems = input(0);
  readonly addLabel = input('Añadir');
  readonly uid = input.required<string>();
  readonly issue = input<StrategyIssue | null>(null);
  readonly itemsChange = output<WeightedItem[]>();

  readonly share = computed(() => shares(this.items().map((item) => item.weight)));
  readonly lines = parseLines;

  nameOf = (item: WeightedItem) => item.label || this.labels()[item.id] || item.id;
  toWeight = (value: string) => Math.max(0, Number(value) || 0);

  patch(index: number, change: Partial<WeightedItem>) {
    this.itemsChange.emit(this.items().map((item, i) => (i === index ? { ...item, ...change } : item)));
  }
  /** A new option gets its id from its first name; once saved the id stays, so past results keep matching. */
  rename(index: number, label: string) {
    const item = this.items()[index];
    const id = /^nuevo(-\d+)?$/.test(item.id) && label.trim() ? slugId(label, this.items().filter((_, i) => i !== index).map((other) => other.id)) : item.id;
    this.patch(index, { id, label });
  }
  add() {
    const taken = this.items().map((item) => item.id);
    this.itemsChange.emit([...this.items(), { id: slugId('nuevo', taken), label: '', weight: 1, ...(this.withTopics() ? { topics: [] } : {}) }]);
  }
  remove(index: number) {
    this.itemsChange.emit(this.items().filter((_, i) => i !== index));
  }
}
