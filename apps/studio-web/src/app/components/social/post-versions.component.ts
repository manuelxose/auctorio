import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { SocialRevision } from '../../models/social-engine.models';
import { TPipe } from '../../services/studio-i18n.service';

const REASON_LABELS: Record<string, string> = { generated: 'Escrita', regenerated: 'Reescrita', edited: 'Editada', restored: 'Restaurada' };

/** Earlier texts of a post (what each change replaced), newest first, each one restorable. */
@Component({
  selector: 'app-post-versions',
  standalone: true,
  imports: [DatePipe, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <p class="au-hint">{{ 'No se pudieron cargar las versiones.' | t }}</p>
    } @else if (!revisions().length) {
      <p class="au-hint">{{ 'Todavía no hay versiones anteriores.' | t }}</p>
    } @else {
      <ul class="pv">
        @for (item of revisions(); track item.id) {
          <li class="pv__item">
            <div class="pv__head">
              <strong>{{ 'Versión {n}' | t: { n: item.revision } }}</strong>
              <span class="au-muted">{{ reasonLabel(item.reason) | t }} · {{ item.createdAt | date: 'd MMM yyyy, HH:mm' }}</span>
              @if (canRestore()) {
                <button class="au-btn au-btn--ghost au-btn--sm" type="button" [disabled]="busy()" (click)="restore.emit(item.revision)">{{ 'Restaurar' | t }}</button>
              }
            </div>
            <details>
              <summary>{{ 'Ver el texto' | t }}</summary>
              <p class="pv__body">{{ item.body }}</p>
            </details>
          </li>
        }
      </ul>
    }
  `,
  styles: [`
    .pv { margin: 0; padding: 0; list-style: none; display: grid; gap: 10px; }
    .pv__head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
    .pv details { font-size: var(--au-fs-body-sm); }
    .pv summary { cursor: pointer; }
    .pv__body { margin: 6px 0 0; white-space: pre-wrap; }
  `],
})
export class PostVersionsComponent {
  readonly revisions = input<readonly SocialRevision[]>([]);
  readonly failed = input(false);
  readonly canRestore = input(false);
  readonly busy = input(false);
  readonly restore = output<number>();
  reasonLabel = (reason: string): string => REASON_LABELS[reason] ?? reason;
}
