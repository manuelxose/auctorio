import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SocialBlocker } from '../../models/social-engine.models';
import { TPipe } from '../../services/studio-i18n.service';
import { SEVERITY_LABELS, blockerFix, groupBlockers } from './social-labels';

/** What stops a post or a channel, by severity, with a link to the page that fixes each cause. Shows the message, never the code. */
@Component({
  selector: 'app-blocker-list',
  standalone: true,
  imports: [RouterLink, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (group of groups(); track group.severity) {
      <section class="blockers" [attr.aria-label]="severityLabels[group.severity] | t">
        <h3 class="blockers__title">{{ severityLabels[group.severity] | t }}</h3>
        <ul class="blockers__list">
          @for (item of group.items; track item.code) {
            <li>
              {{ item.message | t }}
              @if (fixOf(item); as fix) { <a [routerLink]="fix.path">{{ fix.label | t }}</a> }
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: [`
    .blockers { margin: 0 0 var(--au-s3, 12px); }
    .blockers__title { margin: 0 0 4px; font-size: var(--au-fs-body-sm); font-weight: 600; }
    .blockers__list { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: var(--au-fs-body-sm); }
    .blockers__list a { margin-left: 6px; }
  `],
})
export class BlockerListComponent {
  readonly blockers = input.required<readonly SocialBlocker[]>();
  readonly groups = computed(() => groupBlockers(this.blockers()));
  readonly severityLabels = SEVERITY_LABELS;
  readonly fixOf = blockerFix;
}
