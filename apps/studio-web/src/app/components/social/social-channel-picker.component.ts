import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SocialChannel } from '../../models/social-engine.models';
import { TPipe } from '../../services/studio-i18n.service';
import { SOCIAL_CHANNEL_PARAM, SOCIAL_CHANNELS } from './social-channel';
import { CHANNEL_LABELS } from './social-labels';

/**
 * Channel tabs that keep the choice in `?channel=` (other query parameters stay). Read it with socialChannelFromRoute().
 * With `all` there is a first "Todas" tab that clears it.
 */
@Component({
  selector: 'app-social-channel-picker',
  standalone: true,
  imports: [RouterLink, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="au-tabs au-tabs--sub" [attr.aria-label]="'Red social' | t">
      @if (all()) {
        <a class="au-tab" routerLink="." [queryParams]="params(null)" queryParamsHandling="merge"
          [class.is-active]="!channel()" [attr.aria-current]="!channel() ? 'page' : null">{{ 'Todas' | t }}</a>
      }
      @for (item of channels(); track item) {
        <a class="au-tab" routerLink="." [queryParams]="params(item)" queryParamsHandling="merge"
          [class.is-active]="channel() === item" [attr.aria-current]="channel() === item ? 'page' : null">{{ labels[item] | t }}</a>
      }
    </nav>
  `,
})
export class SocialChannelPickerComponent {
  /** The current channel, from socialChannelFromRoute(). */
  readonly channel = input<SocialChannel | null>(null);
  readonly channels = input<readonly SocialChannel[]>(SOCIAL_CHANNELS);
  readonly all = input(false);
  readonly labels = CHANNEL_LABELS;
  params = (value: SocialChannel | null) => ({ [SOCIAL_CHANNEL_PARAM]: value });
}
