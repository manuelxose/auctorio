import { Component, input } from '@angular/core';
import { AppIconComponent } from './app-icon.component';
import { TPipe } from '../../services/studio-i18n.service';

/**
 * Intentional empty state: icon, title, actionable sentence and optional actions
 * projected by the parent.
 */
@Component({
  selector: 'app-empty-state',
  standalone: true,
  imports: [AppIconComponent, TPipe],
  template: `
    <div class="au-empty">
      <span class="au-empty__icon" aria-hidden="true">
        <app-icon [name]="icon()"></app-icon>
      </span>
      <p class="au-empty__title">{{ title() | t }}</p>
      @if (text()) {
        <p class="au-empty__text">{{ text() | t }}</p>
      }
      <div class="au-inline au-mt-2">
        <ng-content></ng-content>
      </div>
    </div>
  `,
})
export class AppEmptyStateComponent {
  readonly icon = input<string>('inbox');
  readonly title = input.required<string>();
  readonly text = input<string | null>(null);
}
