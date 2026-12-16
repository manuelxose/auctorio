import { TestBed } from '@angular/core/testing';
import type { PlannedPost, SocialCalendarItem } from '../../../models/social-engine.models';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { ToastService } from '../../../services/toast.service';
import { SocialCalendarItemComponent } from './social-calendar-item.component';
import { mergeOverrides } from '../../../components/social/post-overrides.component';
import { socialErrorMessage } from '../../../components/social/post-errors';
import { calendarDays, calendarRange, calendarState, emptySlots, groupByDay, shiftAnchor } from './social-calendar';
import { standalonePostInput } from './social-new-post.component';

const item = (over: Partial<SocialCalendarItem>): SocialCalendarItem => ({
  kind: 'plan_item', id: 'i1', channel: 'x', scheduledFor: '2026-12-16T09:00:00.000Z', title: 'Tema', status: 'approved', dimensions: null, postId: null, reasons: [], overrides: null, simulated: false, ...over,
});

describe('social calendar', () => {
  it('names the state of a plan item and of a post from its raw status', () => {
    expect(calendarState(item({ status: 'approved' }))).toBe('planned');
    expect(calendarState(item({ kind: 'post', status: 'processing' }))).toBe('writing');
    expect(calendarState(item({ kind: 'post', status: 'draft' }))).toBe('review');
    expect(calendarState(item({ kind: 'post', status: 'scheduled' }))).toBe('scheduled');
    expect(calendarState(item({ kind: 'post', status: 'published' }))).toBe('published');
    expect(calendarState(item({ kind: 'post', status: 'failed' }))).toBe('failed');
    expect(calendarState(item({ status: 'rejected' }))).toBe('stopped');
  });

  it('shows the Monday-to-Sunday week, or the whole weeks that cover the month', () => {
    expect(calendarDays('week', '2026-12-16')).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
    const month = calendarDays('month', '2026-12-16');
    expect(month[0]).toBe('2026-11-30');
    expect(month[month.length - 1]).toBe('2027-01-03');
    expect(month.length % 7).toBe(0);
    expect(shiftAnchor('month', '2026-12-16', 1)).toBe('2027-01-01');
    expect(shiftAnchor('week', '2026-12-16', -1)).toBe('2026-12-09');
  });

  it('asks the API for the site-local days, and puts each entry on its local day', () => {
    const days = calendarDays('week', '2026-12-16');
    const range = calendarRange(days, 'Europe/Madrid');
    expect(range.from).toBe('2026-12-13T23:00:00.000Z');
    // 23:30 UTC is already the next day in Madrid.
    const grouped = groupByDay(days, [item({ scheduledFor: '2026-12-16T23:30:00.000Z' })], [], 'Europe/Madrid');
    expect(grouped.find((day) => day.items.length)?.date).toBe('2026-12-17');
  });

  it('shows an empty slot with its reasons, unless an entry already holds it', () => {
    const preview = [
      { slot: '2026-12-16T09:00:00.000Z', empty: true, reasons: [{ factor: 'slot', detail: 'Hueco' }, { factor: 'format', detail: 'Ningún formato encaja.' }] },
      { slot: '2026-12-17T09:00:00.000Z', empty: false, reasons: [] },
    ] as unknown as PlannedPost[];
    const slots = emptySlots(preview, 'x');
    expect(slots).toEqual([{ at: '2026-12-16T09:00:00.000Z', channel: 'x', why: ['Ningún formato encaja.'] }]);
    const days = calendarDays('week', '2026-12-16');
    expect(groupByDay(days, [], slots, 'UTC').flatMap((day) => day.slots).length).toBe(1);
    expect(groupByDay(days, [item({})], slots, 'UTC').flatMap((day) => day.slots).length).toBe(0);
  });
});

describe('new publication and overrides', () => {
  const form = { channel: 'x' as const, topic: '  Estreno  ', brief: '', url: '', format: '', date: '', time: '', timeZone: 'UTC' };

  it('builds the request without the blank optional fields and rejects an unusable one', () => {
    expect(standalonePostInput(form)).toEqual({ channel: 'x', topic: 'Estreno' });
    expect(standalonePostInput({ ...form, url: 'https://a.es', format: 'x_thread', date: '2026-12-20', time: '10:30' }))
      .toEqual({ channel: 'x', topic: 'Estreno', url: 'https://a.es', format: 'x_thread', scheduledFor: '2026-12-20T10:30:00.000Z' });
    expect(standalonePostInput({ ...form, topic: ' ' })).toBeNull();
    expect(standalonePostInput({ ...form, date: '2026-12-20' })).toBeNull();
  });

  it('clears blank choices and keeps the prompt and instructions the form does not show', () => {
    const next = mergeOverrides({ promptVersionId: 'p1', instructions: 'Breve', cta: 'Lee más' }, { objective: 'traffic', intent: '', audience: '', pillar: '', cta: '' });
    expect(next as Record<string, unknown>).toEqual({ promptVersionId: 'p1', instructions: 'Breve', objective: 'traffic', intent: null, audience: null, pillar: null, cta: null });
  });

  it('shows a plain sentence for a known error code and the server text otherwise', () => {
    expect(socialErrorMessage({ error: { message: 'plan_item_started' } }, 'x')).toContain('en marcha');
    expect(socialErrorMessage({ error: { message: 'invalid_overrides: cta' } }, 'x')).toContain('ajustes');
    expect(socialErrorMessage({ error: { message: 'Algo falló' } }, 'x')).toBe('Algo falló');
    expect(socialErrorMessage(null, 'x')).toBe('x');
  });
});

describe('calendar item edit', () => {
  it('keeps the stored prompt and instructions, and pins only the choice the person changed', () => {
    TestBed.configureTestingModule({ providers: [{ provide: SocialEngineApiService, useValue: {} }, { provide: ToastService, useValue: {} }] });
    const fixture = TestBed.createComponent(SocialCalendarItemComponent);
    const dimensions = { objective: 'traffic', intent: 'news', audience: null, pillar: 'estrenos', funnel: null, format: 'x_post', origin: 'original', topic: 'T', cta: null, campaignId: null, expectedMetric: 'clicks' };
    fixture.componentRef.setInput('item', item({ dimensions: dimensions as never, overrides: { promptVersionId: 'v1', instructions: 'Más corto', intent: 'news' } }));
    fixture.componentRef.setInput('timeZone', 'UTC');
    fixture.componentRef.setInput('siteId', 'site');
    const page = fixture.componentInstance;
    page.choices.set({ objective: 'traffic', intent: 'news', audience: '', pillar: 'estrenos', cta: 'Suscríbete' });
    page.choicesDirty.set(true);
    expect(page.patch().overrides).toEqual({ promptVersionId: 'v1', instructions: 'Más corto', intent: 'news', objective: null, audience: null, pillar: null, cta: 'Suscríbete' } as never);
  });
});
