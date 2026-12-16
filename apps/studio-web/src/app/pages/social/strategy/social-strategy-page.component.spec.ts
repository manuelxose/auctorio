import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import type { SocialStrategyConfig, StrategyView } from '../../../models/social-engine.models';
import { AppContextService } from '../../../services/app-context.service';
import { ConfirmService } from '../../../services/confirm.service';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { ToastService } from '../../../services/toast.service';
import { SocialStrategyPageComponent } from './social-strategy-page.component';
import { parseStrategyIssue, shares, slugId, withEdit } from './strategy-model';

const config = { cadence: { days: [1], times: ['10:00'], timezone: 'UTC', maxPerDay: 2, maxPerWeek: 10, minGapMinutes: 60 }, voice: { personality: '', tone: 'cercano', style: 'directo' } } as unknown as SocialStrategyConfig;
const view = (patch: object): StrategyView => ({
  effective: { config, provenance: { cadence: 'site', voice: 'default' } as never, versions: [] },
  level: { patch, version: 3 },
  templates: [],
});

describe('strategy logic', () => {
  it('shares add up to 100', () => {
    expect(shares([1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100);
    expect(shares([0, 0])).toEqual([0, 0]);
    expect(shares([3, 1])).toEqual([75, 25]);
  });
  it('builds unique ids from a name', () => {
    expect(slugId('Ofertas de Otoño', [])).toBe('ofertas-de-otono');
    expect(slugId('Ofertas', ['ofertas'])).toBe('ofertas-2');
    expect(slugId('!!!', [])).toBe('nuevo');
  });
  it('places a server validation path on the page', () => {
    expect(parseStrategyIssue('invalid_strategy: cadence.times[1]')).toEqual({ section: 'cadence', field: 'times', index: 1 });
    expect(parseStrategyIssue('invalid_strategy: pillars[0].weight')).toEqual({ section: 'pillars', field: 'weight', index: 0 });
    expect(parseStrategyIssue('invalid_strategy: languages[2]')).toEqual({ section: 'languages', field: null, index: 2 });
    expect(parseStrategyIssue('boom')).toBeNull();
  });
  it('keeps the other sections when one is edited or reset', () => {
    const edited = withEdit({ voice: config.voice }, 'cadence', config.cadence);
    expect(Object.keys(edited)).toEqual(['voice', 'cadence']);
    expect(Object.keys(withEdit(edited, 'voice', undefined))).toEqual(['cadence']);
  });
});

describe('SocialStrategyPageComponent', () => {
  const api = jasmine.createSpyObj<SocialEngineApiService>('SocialEngineApiService', ['getStrategy', 'saveStrategy', 'listCampaigns', 'listStrategyVersions', 'restoreStrategy']);
  const toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error']);

  function create() {
    api.listCampaigns.and.returnValue(of({ items: [] }));
    api.getStrategy.and.returnValue(of(view({ voice: config.voice })));
    TestBed.configureTestingModule({
      providers: [
        { provide: SocialEngineApiService, useValue: api },
        { provide: ToastService, useValue: toast },
        { provide: ConfirmService, useValue: { confirm: () => Promise.resolve(true) } },
        { provide: AppContextService, useValue: { activeSite: () => ({ id: 'site-1' }), can: () => true } },
        { provide: ActivatedRoute, useValue: { queryParamMap: of(convertToParamMap({})), snapshot: { queryParamMap: convertToParamMap({}) } } },
      ],
    });
    const page = TestBed.runInInjectionContext(() => new SocialStrategyPageComponent());
    page.load();
    return page;
  }

  it('loads the level and starts clean', () => {
    const page = create();
    expect(page.draft()).toEqual({ voice: config.voice });
    expect(page.dirty()).toBeFalse();
  });

  it('saves only the sections set at this level, not the inherited strategy', () => {
    const page = create();
    api.saveStrategy.and.returnValue(of(view({ voice: config.voice, cadence: config.cadence })));
    page.onEdit({ key: 'cadence', value: config.cadence });
    expect(page.dirty()).toBeTrue();
    page.save();
    const sent = api.saveStrategy.calls.mostRecent().args;
    expect(sent[0]).toBe('site-1');
    expect(sent[1].level).toBe('site');
    expect(Object.keys(sent[1].patch).sort()).toEqual(['cadence', 'voice']);
    expect(page.dirty()).toBeFalse();
  });

  it('goes back to inherited by leaving the section out, and can undo it', () => {
    const page = create();
    page.onReset('voice');
    expect(page.draft()).toEqual({});
    expect(page.resets()).toEqual(['voice']);
    page.onUndo('voice');
    expect(page.draft()).toEqual({ voice: config.voice });
    expect(page.dirty()).toBeFalse();
  });
});
