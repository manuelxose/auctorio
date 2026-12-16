import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { RegenerateInput, RegeneratePart } from '../../models/social-engine.models';
import { TPipe } from '../../services/studio-i18n.service';

const PARTS: ReadonlyArray<{ id: RegeneratePart; label: string }> = [
  { id: 'text', label: 'El texto' },
  { id: 'hashtags', label: 'Los hashtags' },
  { id: 'slides', label: 'Las diapositivas' },
];

/** Rewrite only the text, the hashtags or the slides of a post, with an optional instruction for the model (this spends AI). */
@Component({
  selector: 'app-post-regenerate',
  standalone: true,
  imports: [FormsModule, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <fieldset class="pr__parts">
      <legend class="au-field__label">{{ 'Qué reescribir' | t }}</legend>
      @for (part of parts(); track part.id) {
        <label class="au-checkbox">
          <input type="checkbox" [checked]="chosen().includes(part.id)" (change)="toggle(part.id)" />
          <span>{{ part.label | t }}</span>
        </label>
      }
    </fieldset>
    <div class="au-field">
      <label class="au-field__label" [for]="'pr-instructions'">{{ 'Indicaciones para el modelo (opcional)' | t }}</label>
      <textarea id="pr-instructions" class="au-textarea" rows="2" maxlength="500" [ngModel]="instructions()" (ngModelChange)="instructions.set($event)"
        [placeholder]="'Por ejemplo: más cercano, sin emojis, empieza por la fecha de estreno' | t"></textarea>
    </div>
    <p class="au-hint">{{ 'Reescribir usa IA y sustituye lo elegido. La versión actual se guarda y se puede restaurar.' | t }}</p>
    <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="busy() || !selected().length" (click)="submit()">{{ 'Reescribir' | t }}</button>
  `,
  styles: [`
    .pr__parts { border: 0; margin: 0 0 var(--au-s3, 12px); padding: 0; display: flex; flex-wrap: wrap; gap: 4px 16px; }
    .pr__parts legend { width: 100%; }
  `],
})
export class PostRegenerateComponent {
  /** Slides exist only in a carousel. */
  readonly carousel = input(false);
  readonly busy = input(false);
  readonly regenerate = output<RegenerateInput>();
  readonly chosen = signal<RegeneratePart[]>(['text', 'hashtags', 'slides']);
  readonly instructions = signal('');

  parts = () => PARTS.filter(({ id }) => id !== 'slides' || this.carousel());
  readonly selected = computed(() => this.parts().map(({ id }) => id).filter((id) => this.chosen().includes(id)));

  toggle(part: RegeneratePart): void {
    this.chosen.update((list) => (list.includes(part) ? list.filter((id) => id !== part) : [...list, part]));
  }

  submit(): void {
    const parts = this.selected();
    if (!parts.length) return;
    const instructions = this.instructions().trim();
    this.regenerate.emit({ parts, ...(instructions ? { instructions } : {}) });
  }
}
