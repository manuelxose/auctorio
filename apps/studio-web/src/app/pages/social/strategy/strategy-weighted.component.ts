import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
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
              <input class="au-input wl__name" [attr.aria-label]="'Nombre' | t" [id]="uid() + 'n' + i" [value]="item.label ?? ''" [placeholder]="'Nombre' | t" [disabled]="readOnly()" maxlength="120" (change)="rename(i, $any($event.target).value)" />
            } @else {
              <span class="wl__name">{{ nameOf(item) | t }}</span>
            }
            <label class="wl__w" [for]="uid() + 'w' + i"><span class="au-muted">{{ 'Peso' | t }}</span><input class="au-input wl__weight" type="number" min="0" step="0.5" [id]="uid() + 'w' + i" [value]="item.weight" [disabled]="readOnly()" (change)="patch(i, { weight: toWeight($any($event.target).value) })" /></label>
            <span class="wl__share" [attr.aria-label]="'Parte del reparto' | t">{{ share()[i] }} %</span>
            @if (hasDetails()) {
              <button type="button" class="au-btn au-btn--ghost au-btn--sm" [attr.aria-expanded]="isOpen(item.id, i)" [attr.aria-controls]="uid() + 'x' + i" (click)="toggle(item.id)">{{ isOpen(item.id, i) ? ('Ocultar' | t) : ('Detalles' | t) }}</button>
            }
            @if (editable()) {
              <button type="button" class="au-btn au-btn--ghost au-btn--sm" [disabled]="readOnly() || items().length <= minItems()" (click)="remove(i)">{{ 'Quitar' | t }}</button>
            }
          </div>
          @if (isOpen(item.id, i)) {
            <div class="wl__more" [id]="uid() + 'x' + i">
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
    .wl { list-style: none; margin: 0 0 var(--au-s3, 12px); padding: 0; display: grid; }
    .wl__row { display: grid; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--au-border); }
    .wl__row.is-bad { border-bottom-color: var(--au-danger); }
    .wl__main { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
    .wl__name { flex: 1 1 200px; min-width: 0; font-size: var(--au-fs-body); }
    .wl__w { display: flex; align-items: center; gap: 6px; flex: none; }
    .wl__weight { width: 80px; flex: none; }
    .wl__share { min-width: 44px; text-align: right; color: var(--au-muted); font-variant-numeric: tabular-nums; }
    .wl__more { display: grid; gap: 10px; max-width: 560px; }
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
  readonly hasDetails = computed(() => this.editable() || this.awareness() || this.withTopics());
  private readonly opened = signal<ReadonlySet<string>>(new Set());

  /** Open on demand; a row with an invalid value opens itself so the problem is seen. */
  isOpen = (id: string, index: number) => this.opened().has(id) || (this.issue()?.index === index && this.hasDetails());
  toggle(id: string) {
    const next = new Set(this.opened());
    if (!next.delete(id)) next.add(id);
    this.opened.set(next);
  }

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
