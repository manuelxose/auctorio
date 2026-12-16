import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { catchError, forkJoin, map, of, type Subscription } from 'rxjs';
import { formatDay, localDate, localTime } from '../../../components/planning/planning-utils';
import { SocialChannelPickerComponent } from '../../../components/social/social-channel-picker.component';
import { socialChannelFromRoute, SOCIAL_CHANNELS } from '../../../components/social/social-channel';
import { socialErrorMessage } from '../../../components/social/post-errors';
import { CHANNEL_LABELS } from '../../../components/social/social-labels';
import { SocialNavComponent } from '../../../components/social/social-nav.component';
import { AppEmptyStateComponent } from '../../../components/ui/app-empty-state.component';
import type { SocialCalendarItem, SocialChannel } from '../../../models/social-engine.models';
import { AppContextService } from '../../../services/app-context.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { StudioApiService } from '../../../services/studio-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { SocialCalendarItemComponent } from './social-calendar-item.component';
import { SocialNewPostComponent } from './social-new-post.component';
import {
  CALENDAR_STATE_LABELS, CALENDAR_STATE_TONES, calendarDays, calendarRange, calendarState, emptySlots, groupByDay, shiftAnchor,
  type CalendarSlot, type CalendarView,
} from './social-calendar';

/** The social plan by week or month: what is planned, written, scheduled and published, and where the plan left a gap. */
@Component({
  selector: 'app-social-calendar-page',
  standalone: true,
  imports: [RouterLink, TPipe, SocialNavComponent, SocialChannelPickerComponent, AppEmptyStateComponent, SocialCalendarItemComponent, SocialNewPostComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="au-page">
      <app-social-nav />
      <header class="cal__head">
        <h2 class="au-panel__title">{{ 'Calendario' | t }}</h2>
        @if (canManage()) {
          <div class="cal__actions">
            <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="busy() || !siteId()" (click)="plan()">{{ 'Planificar ahora' | t }}</button>
            <button class="au-btn au-btn--primary au-btn--sm" type="button" [disabled]="!siteId()" (click)="creating.set(true)">{{ 'Nueva publicación' | t }}</button>
          </div>
        }
      </header>
      @if (canManage()) {
        <p class="au-hint">{{ 'Planificar ahora reparte los huecos de los próximos días. No usa IA ni tiene coste: el texto se escribe después.' | t }}</p>
      } @else {
        <p class="au-hint">{{ 'Puedes ver el calendario. Para planificar o crear publicaciones necesitas permiso para gestionar proyectos.' | t }}</p>
      }

      @if (!siteId()) {
        <app-empty-state icon="calendar" title="Elige un sitio" text="El calendario de redes es de un sitio. Elígelo arriba para verlo." />
      } @else {
        <div class="cal__bar">
          <app-social-channel-picker [channel]="channel()" [all]="true" />
          <div class="cal__nav">
            <div role="group" [attr.aria-label]="'Vista del calendario' | t" class="cal__views">
              <button class="au-btn au-btn--sm" type="button" [class.au-btn--secondary]="view() === 'week'" [class.au-btn--ghost]="view() !== 'week'" [attr.aria-pressed]="view() === 'week'" (click)="view.set('week')">{{ 'Semana' | t }}</button>
              <button class="au-btn au-btn--sm" type="button" [class.au-btn--secondary]="view() === 'month'" [class.au-btn--ghost]="view() !== 'month'" [attr.aria-pressed]="view() === 'month'" (click)="view.set('month')">{{ 'Mes' | t }}</button>
            </div>
            <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="move(-1)">{{ 'Anterior' | t }}</button>
            <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="today()">{{ 'Hoy' | t }}</button>
            <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="move(1)">{{ 'Siguiente' | t }}</button>
            <strong class="cal__range" aria-live="polite">{{ rangeLabel() }}</strong>
          </div>
        </div>
        <p class="au-hint">
          {{ 'Horas de tu sitio:' | t }} {{ timeZone() }} ·
          <a routerLink="/studio/calendar">{{ 'Ver el calendario general' | t }}</a>
        </p>

        @if (error()) {
          <div class="au-banner au-banner--error" role="alert">
            <p>{{ 'No se pudo cargar el calendario.' | t }}</p>
            <button class="au-btn au-btn--secondary au-btn--sm" type="button" (click)="reload.set(reload() + 1)">{{ 'Reintentar' | t }}</button>
          </div>
        } @else if (loading()) {
          <p class="au-hint" role="status">{{ 'Cargando el calendario…' | t }}</p>
        } @else {
          @if (!hasEntries()) {
            <app-empty-state icon="calendar" title="No hay publicaciones en estas fechas" text="Cuando haya huecos planificados o publicaciones, aparecerán aquí." />
          }
          <div class="cal" [class.cal--month]="view() === 'month'" [attr.aria-label]="'Calendario de redes' | t" role="list">
            @for (day of days(); track day.date) {
              <section class="cal__day" role="listitem" [class.cal__day--empty]="!day.items.length && !day.slots.length" [class.is-today]="day.date === todayDate()"
                [class.is-outside]="view() === 'month' && day.date.slice(0, 7) !== anchor().slice(0, 7)">
                <h3 class="cal__date">{{ dayLabel(day.date) }}</h3>
                <ul class="cal__list">
                  @for (item of day.items; track item.kind + item.id) {
                    <li>
                      <button class="cal__item" type="button" (click)="open(item)">
                        <span class="cal__meta">{{ timeOf(item) }} · {{ channelLabels[item.channel] | t }}</span>
                        <span class="cal__title">{{ item.title }}</span>
                        <span [class]="'au-badge au-badge--' + toneOf(item)">{{ stateLabelOf(item) | t }}</span>
                        @if (item.simulated) { <span class="au-badge au-badge--neutral">{{ 'Simulado' | t }}</span> }
                      </button>
                    </li>
                  }
                  @for (slot of day.slots; track slot.at + slot.channel) {
                    <li class="cal__slot">
                      <details>
                        <summary>{{ slotTime(slot) }} · {{ channelLabels[asChannel(slot.channel)] | t }} · {{ 'Sin publicación' | t }}</summary>
                        @for (why of slot.why; track $index) { <p>{{ why | t }}</p> } @empty { <p>{{ 'Nada de lo disponible encajaba con la estrategia en este hueco.' | t }}</p> }
                      </details>
                    </li>
                  }
                </ul>
              </section>
            }
          </div>
        }
      }
    </div>

    @if (selected(); as item) {
      <app-social-calendar-item [item]="item" [timeZone]="timeZone()" [siteId]="siteId()" [canManage]="canManage()" (changed)="reload.set(reload() + 1)" (closed)="selected.set(null)" />
    }
    @if (creating()) {
      <app-social-new-post [siteId]="siteId()" [timeZone]="timeZone()" [initialChannel]="channel()" (closed)="creating.set(false)" />
    }
  `,
  styles: [`
    .cal__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
    .cal__actions, .cal__nav, .cal__views { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .cal__bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
    .cal__range { font-weight: 500; }
    .cal { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); border-top: 1px solid var(--au-border); border-left: 1px solid var(--au-border); }
    .cal__day { min-width: 0; min-height: 96px; padding: 8px; border-right: 1px solid var(--au-border); border-bottom: 1px solid var(--au-border); }
    .cal--month .cal__day { min-height: 72px; }
    .cal__day.is-today .cal__date { color: var(--au-brand); }
    .cal__day.is-outside { background: var(--au-surface-2); }
    .cal__date { margin: 0 0 6px; font-size: var(--au-fs-caption); font-weight: 500; color: var(--au-muted); text-transform: none; }
    .cal__list { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
    .cal__item { display: grid; gap: 2px; width: 100%; padding: 6px; text-align: left; font: inherit; color: inherit; background: none; border: 1px solid var(--au-border); border-radius: var(--au-r-sm); cursor: pointer; }
    .cal__item:hover { background: var(--au-surface-hover); }
    .cal__item .au-badge { justify-self: start; }
    .cal__meta { color: var(--au-muted); font-size: var(--au-fs-caption); }
    .cal__title { font-size: var(--au-fs-body-sm); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }
    .cal--month .cal__title { -webkit-line-clamp: 1; }
    .cal__slot { color: var(--au-muted); font-size: var(--au-fs-caption); }
    .cal__slot summary { cursor: pointer; }
    .cal__slot p { margin: 4px 0 0; }
    @media (max-width: 900px) {
      .cal { grid-template-columns: minmax(0, 1fr); }
      .cal__day--empty { display: none; }
      .cal__day { min-height: 0; }
    }
  `],
})
export class SocialCalendarPageComponent {
  private readonly appContext = inject(AppContextService);
  private readonly api = inject(SocialEngineApiService);
  private readonly studio = inject(StudioApiService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private request?: Subscription;

  readonly channel = socialChannelFromRoute();
  readonly channelLabels = CHANNEL_LABELS;
  readonly stateLabels = CALENDAR_STATE_LABELS;
  readonly siteId = computed(() => this.appContext.activeSite()?.id ?? '');
  readonly canManage = computed(() => this.appContext.can('projects.manage'));
  readonly timeZone = signal(Intl.DateTimeFormat().resolvedOptions().timeZone);
  readonly view = signal<CalendarView>('week');
  readonly anchor = signal(localDate(new Date(), this.timeZone()));
  readonly todayDate = computed(() => localDate(new Date(), this.timeZone()));
  /** Set once the site's timezone is known: dates depend on it. */
  readonly ready = signal(false);
  readonly reload = signal(0);
  readonly loading = signal(true);
  readonly error = signal(false);
  readonly busy = signal(false);
  readonly items = signal<SocialCalendarItem[]>([]);
  readonly slots = signal<CalendarSlot[]>([]);
  readonly selected = signal<SocialCalendarItem | null>(null);
  readonly creating = signal(false);

  readonly dayList = computed(() => calendarDays(this.view(), this.anchor()));
  readonly days = computed(() => groupByDay(this.dayList(), this.items(), this.slots(), this.timeZone()));
  readonly hasEntries = computed(() => this.items().length > 0 || this.slots().length > 0);
  readonly rangeLabel = computed(() => {
    const list = this.dayList();
    return this.view() === 'month'
      ? formatDay(`${this.anchor().slice(0, 7)}-01`, { month: 'long', year: 'numeric' })
      : `${formatDay(list[0], { day: 'numeric', month: 'short' })} - ${formatDay(list[list.length - 1], { day: 'numeric', month: 'short', year: 'numeric' })}`;
  });

  constructor() {
    effect(() => {
      const siteId = this.siteId();
      if (!siteId) return;
      untracked(() => this.loadTimeZone(siteId));
    });
    effect(() => {
      const siteId = this.siteId();
      const ready = this.ready();
      this.reload();
      const days = this.dayList();
      const channel = this.channel();
      const timeZone = this.timeZone();
      if (siteId && ready) untracked(() => this.load(siteId, days, channel, timeZone));
    });
    this.destroyRef.onDestroy(() => this.request?.unsubscribe());
  }

  dayLabel = (date: string): string => formatDay(date, { weekday: 'short', day: 'numeric', month: 'short' });
  timeOf = (item: SocialCalendarItem): string => (item.scheduledFor ? localTime(item.scheduledFor, this.timeZone()) : '');
  slotTime = (slot: CalendarSlot): string => localTime(slot.at, this.timeZone());
  stateLabelOf = (item: SocialCalendarItem): string => CALENDAR_STATE_LABELS[calendarState(item)];
  toneOf = (item: SocialCalendarItem): string => CALENDAR_STATE_TONES[calendarState(item)];
  asChannel = (channel: string) => channel as keyof typeof CHANNEL_LABELS;

  move(step: 1 | -1): void {
    this.anchor.set(shiftAnchor(this.view(), this.anchor(), step));
  }

  today(): void {
    this.anchor.set(this.todayDate());
  }

  open(item: SocialCalendarItem): void {
    this.selected.set(item);
  }

  plan(): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.api.planNow(this.siteId(), this.channel() ?? undefined).subscribe({
      next: ({ planned }) => {
        this.busy.set(false);
        this.toast.success(planned ? tr('Se han planificado {n} publicaciones.', { n: planned }) : 'No había nada nuevo que planificar.');
        this.reload.update((n) => n + 1);
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.error(socialErrorMessage(err, 'No se pudo planificar.'));
      },
    });
  }

  private loadTimeZone(siteId: string): void {
    this.ready.set(false);
    this.studio.getSocialSettings(siteId).pipe(map((settings) => settings.timezone), catchError(() => of(null))).subscribe((zone) => {
      if (zone) {
        try { localDate(new Date(), zone); this.timeZone.set(zone); } catch { /* an invalid zone keeps the browser's */ }
      }
      this.anchor.set(localDate(new Date(), this.timeZone()));
      this.ready.set(true);
    });
  }

  private load(siteId: string, days: string[], channel: SocialChannel | null, timeZone: string): void {
    this.request?.unsubscribe();
    this.loading.set(true);
    this.error.set(false);
    const channels = channel ? [channel] : SOCIAL_CHANNELS;
    // The empty slots come from the planner's preview (no AI, nothing saved); without them the calendar still works.
    this.request = forkJoin([
      this.api.getCalendar(siteId, { ...calendarRange(days, timeZone), channel: channel ?? undefined }),
      ...channels.map((entry) => this.api.previewStrategy(siteId, entry).pipe(map((preview) => emptySlots(preview.posts, entry)), catchError(() => of([] as CalendarSlot[])))),
    ]).subscribe({
      next: ([calendar, ...slots]) => {
        this.items.set(calendar.items);
        this.slots.set(slots.flat());
        this.loading.set(false);
      },
      error: () => {
        this.error.set(true);
        this.loading.set(false);
      },
    });
  }
}
