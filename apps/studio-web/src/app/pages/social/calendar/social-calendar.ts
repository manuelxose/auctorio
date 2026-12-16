import { addDays, localDate, startOfWeek, zonedToUtc } from '../../../components/planning/planning-utils';
import type { BadgeTone } from '../../../components/social/social-labels';
import type { PlannedPost, SocialCalendarItem } from '../../../models/social-engine.models';

export type CalendarState = 'planned' | 'writing' | 'review' | 'ready' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'stopped';

/** Spanish source text: show it with the `t` pipe. */
export const CALENDAR_STATE_LABELS: Record<CalendarState, string> = {
  planned: 'Planificada', writing: 'Escribiendo', review: 'Por aprobar', ready: 'Lista', scheduled: 'Programada',
  publishing: 'Publicando', published: 'Publicada', failed: 'Con error', stopped: 'Detenida',
};
export const CALENDAR_STATE_TONES: Record<CalendarState, BadgeTone> = {
  planned: 'outline', writing: 'info', review: 'warning', ready: 'warning', scheduled: 'brand',
  publishing: 'brand', published: 'success', failed: 'danger', stopped: 'neutral',
};

/**
 * The state of a calendar entry. `status` is raw: the state of the plan item, or for a post its delivery state,
 * else its writing state, else its review state.
 */
export function calendarState(item: Pick<SocialCalendarItem, 'kind' | 'status'>): CalendarState {
  switch (item.status) {
    // A post's `queued` is the writing job or, for a moment, the publication queue: the writing job is the long one.
    case 'queued': case 'processing': case 'generating': return 'writing';
    case 'draft': return 'review';
    case 'approved': return item.kind === 'plan_item' ? 'planned' : 'ready';
    case 'ready': return 'ready';
    case 'scheduled': return 'scheduled';
    case 'publishing': return 'publishing';
    case 'published': return 'published';
    case 'failed': return 'failed';
    case 'rejected': case 'canceled': case 'unpublished': case 'deleted': return 'stopped';
    default: return 'planned';
  }
}

export type CalendarView = 'week' | 'month';

/** Days shown (YYYY-MM-DD, in the site's timezone): the week of `anchor`, or the whole weeks that cover its month. */
export function calendarDays(view: CalendarView, anchor: string): string[] {
  const first = view === 'week' ? startOfWeek(anchor) : startOfWeek(`${anchor.slice(0, 7)}-01`);
  const monthEnd = addDays(`${nextMonth(anchor)}`, -1);
  const last = view === 'week' ? addDays(first, 6) : addDays(startOfWeek(monthEnd), 6);
  const days: string[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) days.push(day);
  return days;
}

/** First day of the month after the one `date` is in. */
function nextMonth(date: string): string {
  const [year, month] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}

/** The anchor one week or one month later (`step` 1) or earlier (-1). */
export function shiftAnchor(view: CalendarView, anchor: string, step: 1 | -1): string {
  if (view === 'week') return addDays(anchor, 7 * step);
  const [year, month] = anchor.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 + step, 1)).toISOString().slice(0, 10);
}

/** The UTC range for the request: from the start of the first day to the end of the last, in the site's timezone. */
export function calendarRange(days: readonly string[], timeZone: string): { from: string; to: string } {
  return { from: zonedToUtc(days[0], '00:00', timeZone).toISOString(), to: zonedToUtc(days[days.length - 1], '23:59', timeZone).toISOString() };
}

export type CalendarSlot = { at: string; channel: string; why: string[] };
export type CalendarDay = { date: string; items: SocialCalendarItem[]; slots: CalendarSlot[] };

/** Slots the planner left empty, with the reasons it gives (the first reason only names the slot). */
export function emptySlots(preview: readonly PlannedPost[], channel: string): CalendarSlot[] {
  return preview.filter((post) => post.empty).map((post) => ({ at: new Date(post.slot).toISOString(), channel, why: post.reasons.slice(1).map((reason) => reason.detail) }));
}

/** Entries and empty slots per day. A slot that already holds an entry of its channel is not shown as empty. */
export function groupByDay(days: readonly string[], items: readonly SocialCalendarItem[], slots: readonly CalendarSlot[], timeZone: string): CalendarDay[] {
  const result = new Map<string, CalendarDay>(days.map((date) => [date, { date, items: [], slots: [] }]));
  for (const item of items) if (item.scheduledFor) result.get(localDate(item.scheduledFor, timeZone))?.items.push(item);
  for (const slot of slots) {
    const day = result.get(localDate(slot.at, timeZone));
    if (day && !day.items.some((item) => item.channel === slot.channel && item.scheduledFor && Math.abs(new Date(item.scheduledFor).getTime() - new Date(slot.at).getTime()) < 60_000)) day.slots.push(slot);
  }
  return [...result.values()];
}
