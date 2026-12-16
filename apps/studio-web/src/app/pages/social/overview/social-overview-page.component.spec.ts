import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import type { SocialOverview } from '../../../models/social-engine.models';
import { AppContextService } from '../../../services/app-context.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { SocialOverviewPageComponent, attentionLabel } from './social-overview-page.component';

const channel = (over: Record<string, unknown> = {}) => ({ channel: 'x', configuredMode: 'inherit', accountConnected: false, blockers: [], ...over });
const overview = (over: Partial<SocialOverview> = {}, channels: unknown[] = [channel()]): SocialOverview => ({
  policy: { reviewPending: false, paused: false, channels } as never, next: [], attention: [],
  spend: { todayUsd: 0, monthUsd: 0, dailyLimitUsd: null, monthlyLimitUsd: null }, ...over,
});

function setup(data: SocialOverview, strategy: boolean) {
  TestBed.configureTestingModule({ providers: [
    provideRouter([]),
    { provide: AppContextService, useValue: { activeSite: () => ({ id: 'site' }), can: () => false } },
    { provide: SocialEngineApiService, useValue: { getOverview: () => of(data), getStrategy: () => (strategy ? of({ level: { version: 1 } }) : throwError(() => new Error('x'))) } },
  ] });
  const page = TestBed.runInInjectionContext(() => new SocialOverviewPageComponent());
  page.load();
  return page;
}

describe('Social overview', () => {
  it('never prints a raw reason code', () => {
    expect(attentionLabel('release_blocked')).toContain('Volverá al calendario');
    expect(attentionLabel('something_new')).toBe('Necesita atención.');
  });

  it('shows the first steps with their real state on an empty site', () => {
    const page = setup(overview(), false);
    expect(page.steps().map((step) => step.done)).toEqual([false, false, false]);
    expect(page.showSteps()).toBeTrue();
  });

  it('marks steps done and hides them once something is planned', () => {
    const page = setup(overview({ next: [{ kind: 'post', id: '1', socialContentId: '1', channel: 'x', scheduledFor: null, title: '', status: 'scheduled' }] }, [channel({ accountConnected: true, configuredMode: 'assisted' })]), true);
    expect(page.steps().every((step) => step.done)).toBeTrue();
    expect(page.showSteps()).toBeFalse();
  });
});
