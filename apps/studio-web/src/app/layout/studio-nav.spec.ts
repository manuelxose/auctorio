import { SOCIAL_TABS, STUDIO_NAV, activeNavItem, adminItems, canSeeNavItem, isItemPage, sectionFor } from './studio-nav';

describe('studio nav (M5)', () => {
  it('lists every route exactly once', () => {
    const paths = STUDIO_NAV.flatMap((group) => group.items.map((item) => item.path));
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('groups Artículos and Redes under Publicaciones and Oportunidades under Home', () => {
    const bar = STUDIO_NAV.filter((group) => !group.hidden);
    expect(bar.map((group) => group.label)).toEqual(['Inicio', 'Calendario', 'Publicaciones', 'Resultados', 'Avanzado', 'Configuración']);
    expect(bar.find((group) => group.id === 'articles')?.items.map((item) => item.label)).toEqual(['Artículos', 'Redes', 'Cola de revisión', 'Biblioteca multimedia']);
    expect(bar.find((group) => group.id === 'home')?.items.map((item) => item.label)).toContain('Oportunidades');
    expect(bar.filter((group) => group.end).map((group) => group.id)).toEqual(['advanced', 'settings']);
  });

  it('keeps the specialist tools under Advanced', () => {
    const advanced = STUDIO_NAV.find((group) => group.id === 'advanced')!;
    expect(advanced.items.map((item) => item.label)).toEqual([
      'Inteligencia del sitio', 'Competidores', 'Investigación SEO', 'Fuentes', 'Bandeja',
    ]);
  });

  it('puts the everyday tools next to their area', () => {
    const labels = (id: string) => STUDIO_NAV.find((group) => group.id === id)!.items.map((item) => item.label);
    expect(labels('calendar')).toEqual(['Calendario', 'Plan editorial']);
    expect(labels('articles')).toEqual(['Artículos', 'Redes', 'Cola de revisión', 'Biblioteca multimedia']);
    expect(labels('results')).toEqual(['Resultados', 'Search Console', 'Oportunidades SEO', 'Trabajos en segundo plano']);
  });

  it('lights up the area of deep links', () => {
    expect(activeNavItem('/studio/content/abc')?.group.id).toBe('articles');
    expect(activeNavItem('/studio/content/new')?.group.id).toBe('articles');
    expect(activeNavItem('/studio/results')?.group.id).toBe('results');
    expect(activeNavItem('/studio/social?tab=x')?.group.id).toBe('articles');
    expect(activeNavItem('/studio/opportunities?tab=quora')?.group.id).toBe('home');
    expect(activeNavItem('/studio/settings/social')?.group.id).toBe('articles');
    expect(activeNavItem('/studio/social/analytics')?.item.label).toBe('Redes');
  });

  it('opens the social summary and keeps one routed section per social page', () => {
    const redes = activeNavItem('/studio/social')!.item;
    expect(redes.sections?.[0].path).toBe('/studio/social/overview');
    expect(redes.sections?.map(({ label }) => label)).toEqual(['Resumen', 'Calendario', 'Publicaciones', 'Estrategia', 'Automatización', 'Prompts', 'Resultados']);
    expect(redes.ownTabs).toBeTrue();
    expect(SOCIAL_TABS.map((tab) => tab.path).includes('/studio/settings/social')).toBeTrue();
    expect(isItemPage(redes, '/studio/social')).toBeTrue();
    expect(isItemPage(redes, '/studio/settings/social')).toBeTrue();
    expect(isItemPage(redes, '/studio/social/strategy')).toBeFalse();
  });

  it('matches the reference Settings hierarchy and preserves legacy paths', () => {
    const settings = STUDIO_NAV.find((group) => group.id === 'settings')!;
    const visible = (permissions: string[], platform = false) => settings.items
      .filter((item) => item.sidebar !== false && canSeeNavItem(item, permissions, platform)).map((item) => item.label);
    const base = ['Sitios', 'Escritura', 'SEO del sitio', 'Modo y ritmo', 'Conexiones', 'Descubrimiento web', 'Herramientas del asistente'];
    expect(visible([])).toEqual(base);
    expect(visible(['users.manage', 'workspace.manage'], true)).toEqual(base);
    expect(settings.items.filter((item) => item.sidebar !== false).flatMap((item) => item.sections ?? []).length).toBe(22);
    expect(STUDIO_NAV.find((group) => group.id === 'advanced')!.items.flatMap((item) => item.sections ?? []).length).toBe(17);
    expect(activeNavItem('/studio/admin/ai')?.item.platformAdminOnly).toBeTrue();
    expect(activeNavItem('/studio/admin/seo')?.item.sections?.map(({ label }) => label)).toContain('Operaciones SEO');
    expect(settings.items.some((item) => item.path === '/studio/settings/social')).toBeFalse();
    expect(sectionFor('/studio/operations', 'workers')).toBe('queues');
    expect(sectionFor('/studio/operations', 'cost')).toBe('costs');
    expect(sectionFor('/studio/sources', 'technical')).toBe('settings');
  });

  it('keeps team and system tools in the administration mode, by permission', () => {
    const labels = (permissions: string[], platform = false) => adminItems(permissions, platform).map((item) => item.label);
    expect(STUDIO_NAV.find((group) => group.id === 'admin')?.hidden).toBeTrue();
    expect(labels([])).toEqual([]);
    expect(labels(['users.manage'])).toEqual(['Personas', 'Roles y permisos']);
    expect(labels(['roles.manage'])).toEqual(['Roles y permisos']);
    expect(labels(['workspace.manage'])).toEqual(['Salud del sistema']);
    expect(labels([], true)).toEqual(['Administración global']);
    expect(activeNavItem('/studio/settings/team')?.group.id).toBe('admin');
    expect(activeNavItem('/studio/admin/ai')?.group.id).toBe('admin');
  });
});