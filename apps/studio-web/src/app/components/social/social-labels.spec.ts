import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { SocialBlocker } from '../../models/social-engine.models';
import { AppContextService } from '../../services/app-context.service';
import { BLOCKER_FIXES, blockerFix, groupBlockers, labelOf, OBJECTIVE_LABELS } from './social-labels';
import { SocialNavComponent } from './social-nav.component';

const blocker = (code: SocialBlocker['code'], severity: SocialBlocker['severity']): SocialBlocker => ({ code, severity, message: code });

describe('social labels', () => {
  it('shows an unknown id as readable words', () => {
    expect(labelOf(OBJECTIVE_LABELS, 'traffic')).toBe('Tráfico');
    expect(labelOf(OBJECTIVE_LABELS, 'mi_objetivo')).toBe('Mi objetivo');
    expect(labelOf(OBJECTIVE_LABELS, null)).toBe('');
  });

  it('groups blockers most serious first and points each cause to the page that fixes it', () => {
    const groups = groupBlockers([blocker('dry_run_active', 'info'), blocker('account_missing', 'all'), blocker('budget_exhausted', 'automation')]);
    expect(groups.map((group) => group.severity)).toEqual(['all', 'automation', 'info']);
    expect(blockerFix(blocker('account_expired', 'all'))?.path).toBe('/studio/connections');
    expect(blockerFix(blocker('channel_manual', 'automation'))?.path).toBe('/studio/social/automation');
    expect(blockerFix(blocker('budget_exhausted', 'automation'))?.path).toBe('/studio/social/strategy');
    expect(blockerFix(blocker('delivery_uncertain', 'all'))).toBeNull();
    expect(Object.keys(BLOCKER_FIXES).length).toBeGreaterThan(10);
  });
});

describe('SocialNavComponent', () => {
  function tabs(permissions: string[]): string[] {
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: AppContextService, useValue: { permissions: () => permissions } }] });
    const fixture = TestBed.createComponent(SocialNavComponent);
    return fixture.componentInstance.tabs().map((tab) => tab.id);
  }

  it('hides prompts without prompts.manage and results without analytics.read', () => {
    expect(tabs([])).toEqual(['overview', 'calendar', 'posts', 'strategy', 'automation', 'settings']);
  });

  it('shows every tab to a person who may manage prompts and read analytics', () => {
    expect(tabs(['prompts.manage', 'analytics.read'])).toEqual(['overview', 'calendar', 'posts', 'strategy', 'automation', 'prompts', 'analytics', 'settings']);
  });
});
