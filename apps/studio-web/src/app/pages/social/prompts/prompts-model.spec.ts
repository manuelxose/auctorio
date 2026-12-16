import { SURFACE_GROUPS, insertVariable, surfaceState, winningAssignment, type LibraryAssignment, type LibraryPreset } from './prompts-model';

const base = { surface: 'social_post', level: 'site', siteId: 's1', channel: null, campaignId: null, format: null, intent: null, audience: null } as const;
const make = (id: string, over: Partial<LibraryAssignment>): LibraryAssignment => ({ ...base, id, versionId: `v-${id}`, assignmentKey: id, ...over });

describe('winningAssignment', () => {
  const published = (...ids: string[]) => new Set(ids.map((id) => `v-${id}`));

  it('prefers the more specific level', () => {
    const list = [make('site', {}), make('channel', { level: 'channel', channel: 'x' }), make('tenant', { level: 'tenant', siteId: null })];
    expect(winningAssignment(list, published('site', 'channel', 'tenant'), { siteId: 's1', channel: 'x' })?.id).toBe('channel');
    expect(winningAssignment(list, published('site', 'channel', 'tenant'), { siteId: 's1', channel: 'instagram' })?.id).toBe('site');
  });

  it('ignores unpublished versions and falls back to the built-in text', () => {
    expect(winningAssignment([make('site', {})], published(), { siteId: 's1' })).toBeNull();
  });

  it('needs every named selector to match and prefers more selectors', () => {
    const list = [make('plain', {}), make('format', { format: 'x_post' }), make('both', { format: 'x_post', intent: 'news' })];
    const all = published('plain', 'format', 'both');
    expect(winningAssignment(list, all, { siteId: 's1', format: 'x_post', intent: 'news' })?.id).toBe('both');
    expect(winningAssignment(list, all, { siteId: 's1', format: 'x_post' })?.id).toBe('format');
    expect(winningAssignment(list, all, { siteId: 's1', format: 'x_thread' })?.id).toBe('plain');
  });

  it('does not use another site', () => {
    expect(winningAssignment([make('other', { siteId: 's2' })], published('other'), { siteId: 's1' })).toBeNull();
  });
});

describe('insertVariable', () => {
  it('replaces the selection and moves the caret after the token', () => {
    expect(insertVariable('Hola XX fin', 'tema', 5, 7)).toEqual({ text: 'Hola {{tema}} fin', caret: 13 });
  });
  it('clamps positions', () => {
    expect(insertVariable('ab', 'x', 9, 3).text).toBe('ab{{x}}');
  });
});

describe('surfaceState', () => {
  const preset = (assignments: LibraryAssignment[]) => ({ assignments } as LibraryPreset);
  it('tells unavailable, custom and default apart', () => {
    expect(surfaceState({ available: false }, [])).toBe('unavailable');
    expect(surfaceState({ available: true }, [preset([make('a', {})])])).toBe('custom');
    expect(surfaceState({ available: true }, [preset([])])).toBe('default');
  });
  it('lists every surface once', () => {
    const ids = SURFACE_GROUPS.flatMap((g) => g.surfaces);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(15);
  });
});
