import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { zonedToUtc } from '../../../components/planning/planning-utils';
import { PostDialogComponent } from '../../../components/social/post-dialog.component';
import { socialErrorMessage } from '../../../components/social/post-errors';
import { CHANNEL_LABELS, FORMAT_LABELS } from '../../../components/social/social-labels';
import { SOCIAL_CHANNELS } from '../../../components/social/social-channel';
import type { SocialChannel, SocialContentType, StandalonePostInput } from '../../../models/social-engine.models';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';

const FORMATS: Record<SocialChannel, readonly SocialContentType[]> = {
  x: ['x_post', 'x_thread'],
  instagram: ['instagram_carousel', 'instagram_story', 'instagram_caption'],
  facebook: ['facebook_post'],
};

/** The body of POST /social/posts from the form; blank optional fields are left out. `null` when the topic or the time is not valid. */
export function standalonePostInput(form: {
  channel: SocialChannel; topic: string; brief: string; url: string; format: string; date: string; time: string; timeZone: string;
}): StandalonePostInput | null {
  const topic = form.topic.trim();
  if (!topic || topic.length > 280) return null;
  const hasWhen = !!form.date || !!form.time;
  if (hasWhen && !(/^\d{4}-\d{2}-\d{2}$/.test(form.date) && /^\d{2}:\d{2}$/.test(form.time))) return null;
  return {
    channel: form.channel,
    topic,
    ...(form.brief.trim() ? { brief: form.brief.trim() } : {}),
    ...(form.url.trim() ? { url: form.url.trim() } : {}),
    ...(form.format ? { format: form.format as SocialContentType } : {}),
    ...(hasWhen ? { scheduledFor: zonedToUtc(form.date, form.time, form.timeZone).toISOString() } : {}),
  };
}

/** "Nueva publicación": a post with no article. It starts writing as soon as it is created. */
@Component({
  selector: 'app-social-new-post',
  standalone: true,
  imports: [FormsModule, TPipe, PostDialogComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-post-dialog #dialog heading="Nueva publicación" [dirty]="dirty()" (closed)="closed.emit()">
      <p class="au-dialog__body">{{ 'Una publicación que no sale de un artículo. En cuanto la crees empieza a escribirse, y eso usa IA.' | t }}</p>
      <div class="np">
        <div class="au-field">
          <label class="au-field__label" for="np-channel">{{ 'Red' | t }}</label>
          <select id="np-channel" class="au-select" [ngModel]="channel()" (ngModelChange)="setChannel($event)">
            @for (item of channels; track item) { <option [value]="item">{{ labels[item] | t }}</option> }
          </select>
        </div>
        <div class="au-field">
          <label class="au-field__label" for="np-topic">{{ 'Tema' | t }}</label>
          <input id="np-topic" class="au-input" maxlength="280" required [ngModel]="topic()" (ngModelChange)="topic.set($event)" />
        </div>
        <div class="au-field">
          <label class="au-field__label" for="np-brief">{{ 'Resumen de lo que quieres contar (opcional)' | t }}</label>
          <textarea id="np-brief" class="au-textarea" rows="3" maxlength="4000" [ngModel]="brief()" (ngModelChange)="brief.set($event)"></textarea>
        </div>
        <details class="np__more">
          <summary>{{ 'Más opciones' | t }}</summary>
          <div class="au-field">
            <label class="au-field__label" for="np-url">{{ 'Enlace (opcional)' | t }}</label>
            <input id="np-url" class="au-input" type="url" inputmode="url" placeholder="https://" [ngModel]="url()" (ngModelChange)="url.set($event)" />
          </div>
          <div class="au-field">
            <label class="au-field__label" for="np-format">{{ 'Formato' | t }}</label>
            <select id="np-format" class="au-select" [ngModel]="format()" (ngModelChange)="format.set($event)">
              <option value="">{{ 'El que recomiende la estrategia' | t }}</option>
              @for (item of formats(); track item) { <option [value]="item">{{ formatLabels[item] | t }}</option> }
            </select>
          </div>
          <div class="np__when">
            <div class="au-field">
              <label class="au-field__label" for="np-date">{{ 'Día (vacío: ahora)' | t }}</label>
              <input id="np-date" type="date" class="au-input" [ngModel]="date()" (ngModelChange)="date.set($event)" />
            </div>
            <div class="au-field">
              <label class="au-field__label" for="np-time">{{ 'Hora' | t }}</label>
              <input id="np-time" type="time" class="au-input" [ngModel]="time()" (ngModelChange)="time.set($event)" />
            </div>
          </div>
          <p class="au-hint">{{ 'La hora es la de tu sitio:' | t }} {{ timeZone() }}</p>
          @if ((date() || time()) && !(date() && time())) { <p class="au-hint" role="alert">{{ 'Pon el día y la hora, o deja los dos vacíos.' | t }}</p> }
        </details>
      </div>
      <div class="au-dialog__actions">
        <button class="au-btn au-btn--ghost au-btn--sm" type="button" [disabled]="busy()" (click)="dialog.requestClose()">{{ 'Cancelar' | t }}</button>
        <button class="au-btn au-btn--primary au-btn--sm" type="button" [disabled]="busy() || !payload()" (click)="create(dialog)">{{ 'Crear y escribir' | t }}</button>
      </div>
    </app-post-dialog>
  `,
  styles: [`
    .np { display: grid; gap: 12px; margin-bottom: 16px; }
    .np__more { font-size: var(--au-fs-body-sm); display: grid; gap: 12px; }
    .np__more summary { cursor: pointer; margin-bottom: 8px; }
    .np__when { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; }
  `],
})
export class SocialNewPostComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  readonly siteId = input.required<string>();
  readonly timeZone = input.required<string>();
  /** The channel the calendar is filtered to, if any. */
  readonly initialChannel = input<SocialChannel | null>(null);
  readonly closed = output<void>();

  readonly channels = SOCIAL_CHANNELS;
  readonly labels = CHANNEL_LABELS;
  readonly formatLabels = FORMAT_LABELS;
  readonly channel = linkedSignal<SocialChannel>(() => { const channel = this.initialChannel(); return channel && SOCIAL_CHANNELS.includes(channel) ? channel : 'instagram'; });
  readonly topic = signal('');
  readonly brief = signal('');
  readonly url = signal('');
  readonly format = signal('');
  readonly date = signal('');
  readonly time = signal('');
  readonly busy = signal(false);
  readonly formats = computed(() => FORMATS[this.channel()]);
  readonly dirty = computed(() => !!(this.topic() || this.brief() || this.url()));
  readonly payload = computed(() => standalonePostInput({
    channel: this.channel(), topic: this.topic(), brief: this.brief(), url: this.url(), format: this.format(), date: this.date(), time: this.time(), timeZone: this.timeZone(),
  }));

  setChannel(channel: SocialChannel): void {
    this.channel.set(channel);
    this.format.set('');
  }

  create(dialog: PostDialogComponent): void {
    const input = this.payload();
    if (!input || this.busy()) return;
    this.busy.set(true);
    this.api.createPost(this.siteId(), input).subscribe({
      next: ({ id }) => {
        this.busy.set(false);
        this.toast.success('Publicación creada. Se está escribiendo.');
        dialog.requestClose(true);
        void this.router.navigate(['/studio/social'], { queryParams: { tab: input.channel, post: id } });
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.error(socialErrorMessage(err, 'No se pudo crear la publicación.'));
      },
    });
  }
}
