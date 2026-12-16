import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { StrategyVersion } from '../../../models/social-engine.models';
import { TPipe } from '../../../services/studio-i18n.service';
import { SOURCE_LABELS } from './strategy-model';

/** The saved versions of one level, newest first. Restoring adds a new version; nothing is erased. */
@Component({
  selector: 'app-strategy-versions',
  standalone: true,
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!versions().length) {
      <p class="au-muted">{{ 'Todavía no se ha guardado ninguna versión en este nivel.' | t }}</p>
    } @else {
      <div class="au-table-wrap au-table-wrap--scrollable">
        <table class="au-table au-table--compact">
          <thead>
            <tr>
              <th scope="col">{{ 'Versión' | t }}</th><th scope="col">{{ 'Fecha' | t }}</th><th scope="col">{{ 'Quién' | t }}</th><th scope="col">{{ 'Nota' | t }}</th><th scope="col"><span class="sr-only">{{ 'Acciones' | t }}</span></th>
            </tr>
          </thead>
          <tbody>
            @for (item of versions(); track item.version) {
              <tr>
                <td>{{ item.version }} @if (item.active) { <span class="au-badge au-badge--success">{{ 'Activa' | t }}</span> }</td>
                <td>{{ when(item.createdAt) }}</td>
                <td>{{ (sources[item.source] ?? item.source) | t }}</td>
                <td>{{ item.note ?? '' }}</td>
                <td>
                  @if (!item.active && canEdit()) {
                    <button type="button" class="au-btn au-btn--secondary au-btn--sm" [disabled]="busy()" (click)="restore.emit(item.version)">{{ 'Restaurar' | t }}</button>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
  styles: [`.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }`],
})
export class StrategyVersionsComponent {
  readonly versions = input.required<readonly StrategyVersion[]>();
  readonly canEdit = input(false);
  readonly busy = input(false);
  readonly restore = output<number>();
  readonly sources = SOURCE_LABELS;
  when = (iso: string) => new Date(iso).toLocaleString();
}
