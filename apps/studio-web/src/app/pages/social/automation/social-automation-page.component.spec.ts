import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import type { SitePolicy } from '../../../models/social-engine.models';
import { AppContextService } from '../../../services/app-context.service';
import { ConfirmService } from '../../../services/confirm.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { ToastService } from '../../../services/toast.service';
import { SocialAutomationPageComponent } from './social-automation-page.component';
import { channelState } from './social-automation-shared';

const policy = { siteMode: 'assisted', paused: false, reviewPending: false, emergencyStop: { active: false }, channels: [
  { channel: 'x', configuredMode: 'inherit', effectiveMode: 'assisted', accountConnected: false },
  { channel: 'instagram', configuredMode: 'manual', effectiveMode: 'manual', accountConnected: true },
] } as unknown as SitePolicy;

function setup(confirmed: boolean) {
  const setPolicy = jasmine.createSpy('setPolicy').and.returnValue(of(policy));
  TestBed.configureTestingModule({ providers: [
    provideRouter([]),
    { provide: AppContextService, useValue: { activeSite: () => ({ id: 'site' }), can: () => true } },
    { provide: SocialEngineApiService, useValue: { getPolicy: () => of(policy), getCapabilities: () => of({ items: [] }), setPolicy } },
    { provide: ConfirmService, useValue: { confirm: jasmine.createSpy('confirm').and.resolveTo(confirmed) } },
    { provide: ToastService, useValue: { success: () => {}, error: () => {} } },
  ] });
  const page = TestBed.runInInjectionContext(() => new SocialAutomationPageComponent());
  page.load();
  return { page, setPolicy };
}

describe('Social automation page', () => {
  it('sends only the channels that changed', async () => {
    const { page, setPolicy } = setup(true);
    expect(page.changes()).toEqual([]);
    page.pick('instagram', 'assisted');
    await page.save();
    expect(setPolicy).toHaveBeenCalledWith('site', { instagram: 'assisted' });
  });

  it('does not save autopilot until the person confirms it', async () => {
    const { page, setPolicy } = setup(false);
    page.pick('x', 'autopilot');
    await page.save();
    expect(setPolicy).not.toHaveBeenCalled();
    expect(page.changes().length).toBe(1);
  });

  it('a channel with no account never says it publishes', () => {
    expect(channelState({ effectiveMode: 'autopilot', accountConnected: false, publicationAuthorized: true } as never)).toBe('No publica: no hay cuenta conectada.');
  });
});
