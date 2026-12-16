import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ChannelMode } from '../../models/social-engine.models';
import { TPipe } from '../../services/studio-i18n.service';
import { MODE_HINTS, MODE_LABELS, MODE_TONES } from './social-labels';

/** The mode of a channel as a badge. The hint is the tooltip; `inherited` adds "(del sitio)" when the mode comes from the site. */
@Component({
  selector: 'app-channel-mode-badge',
  standalone: true,
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span [class]="'au-badge au-badge--' + tone()" [attr.title]="hint() | t">{{ label() | t }}@if (inherited()) { · {{ 'del sitio' | t }}}</span>`,
})
export class ChannelModeBadgeComponent {
  readonly mode = input.required<ChannelMode>();
  readonly inherited = input(false);
  readonly label = computed(() => MODE_LABELS[this.mode()]);
  readonly hint = computed(() => MODE_HINTS[this.mode()]);
  readonly tone = computed(() => MODE_TONES[this.mode()]);
}
