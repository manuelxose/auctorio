import type { StudioIconName } from '../components/ui/app-icon.component';

export type StudioNavItem = {
  label: string;
  path: string;
  icon: StudioIconName;
  platformAdminOnly?: boolean;
  sidebar?: false;
  /** At least one of these effective workspace permissions is required. */
  permissions?: readonly string[];
  /** Small label shown above this item in the sidebar. */
  heading?: string;
  /** One line: what the user does here. Shown as the item's tooltip. */
  hint?: string;
  /** Sections of the page listed under the item. The first is the default. */
  sections?: StudioNavSection[];
  /** The pages draw their own tabs, so the shell does not repeat the sections. */
  ownTabs?: true;
  /** Other pages that belong to this item and light it up. */
  also?: readonly string[];
};
export type StudioNavSection = { id: string; label: string; queryParam?: 'view'; path?: string; aliases?: readonly string[]; permissions?: readonly string[] };
export const SOCIAL_SECTIONS = [
  { id: 'instagram', label: 'Instagram' },
  { id: 'x', label: 'X' },
  { id: 'facebook', label: 'Facebook' },
] satisfies Array<{ id: 'instagram' | 'x' | 'facebook'; label: string }>;

/** Tabs of the social area, in order. Each page of the area shows them through <app-social-nav>. */
export const SOCIAL_TABS = [
  { id: 'overview', label: 'Resumen', path: '/studio/social/overview' },
  { id: 'calendar', label: 'Calendario', path: '/studio/social/calendar' },
  { id: 'posts', label: 'Publicaciones', path: '/studio/social' },
  { id: 'strategy', label: 'Estrategia', path: '/studio/social/strategy' },
  { id: 'automation', label: 'Automatización', path: '/studio/social/automation' },
  { id: 'prompts', label: 'Prompts', path: '/studio/social/prompts', permissions: ['prompts.manage'] },
  { id: 'analytics', label: 'Resultados', path: '/studio/social/analytics', permissions: ['analytics.read'] },
  { id: 'settings', label: 'Conexiones y ajustes', path: '/studio/settings/social' },
] as const satisfies readonly StudioNavSection[];

export const SOCIAL_VIEWS = [
  { id: 'drafts', label: 'Borradores', queryParam: 'view' },
  { id: 'templates', label: 'Plantillas', queryParam: 'view' },
  { id: 'stats', label: 'Estadísticas', queryParam: 'view' },
] as const satisfies readonly StudioNavSection[];

export const OPPORTUNITY_SECTIONS = [
  { id: 'reddit', label: 'Reddit' },
  { id: 'quora', label: 'Quora' },
] as const;

/** A primary area (horizontal nav). Its items are the contextual sidebar's tools. */
export type StudioNavGroup = {
  id: string;
  label: string;
  icon: StudioIconName;
  items: StudioNavItem[];
  /** Reached from the account menu, not the horizontal nav. */
  hidden?: boolean;
  /** Sits at the far end of the horizontal nav. */
  end?: boolean;
};

/**
 * Studio information architecture: Inicio · Calendario · Publicaciones ·
 * Resultados · Configuración, with the specialist tools under Avanzado and the
 * team/system tools in a separate administration mode. Each route appears
 * exactly once; other pages link to it. Profile lives in the account menu.
 * Labels are Spanish source text, translated with StudioI18nService.
 */
export const STUDIO_NAV: StudioNavGroup[] = [
  {
    id: 'home',
    label: 'Inicio',
    icon: 'overview',
    items: [
      { label: 'Resumen', path: '/studio/overview', icon: 'overview', hint: 'Qué necesita tu atención hoy y cuál es el siguiente paso.' },
      { label: 'Notificaciones', path: '/studio/notifications', icon: 'bell', hint: 'Lee lo que ha pasado y ve directo al elemento.' },
      { label: 'Oportunidades', path: '/studio/opportunities', icon: 'message', sections: [...OPPORTUNITY_SECTIONS] },
    ],
  },
  {
    id: 'calendar',
    label: 'Calendario',
    icon: 'calendar',
    items: [
      { label: 'Calendario', path: '/studio/calendar', icon: 'calendar', hint: 'Los próximos 30 días: añade palabras clave, mueve artículos, revisa borradores.' },
      {
        label: 'Plan editorial', path: '/studio/plan', icon: 'plan', hint: 'Temas propuestos y en qué paso está cada uno.',
        sections: [{ id: 'backlog', label: 'Backlog' }, { id: 'pipeline', label: 'Pipeline' }],
      },
    ],
  },
  {
    id: 'articles',
    label: 'Publicaciones',
    icon: 'content',
    items: [
      { label: 'Artículos', path: '/studio/content', icon: 'content', hint: 'Consulta, aprueba y publica los artículos de la web.' },
      {
        label: 'Redes', path: '/studio/social', icon: 'share', ownTabs: true, also: ['/studio/settings/social'],
        sections: SOCIAL_TABS.filter((tab) => tab.id !== 'settings'), hint: 'Planifica, escribe, publica y mide tus redes.',
      },
      {
        label: 'Cola de revisión', path: '/studio/review-queue', icon: 'sparkles', hint: 'Artículos que esperan a una persona antes de publicarse.',
        sections: [{ id: 'pending', label: 'Pendientes' }, { id: 'history', label: 'Historial' }],
      },
      {
        label: 'Biblioteca multimedia', path: '/studio/media', icon: 'media', hint: 'Imágenes de los artículos: las que fallaron y las que no se usan.',
        sections: [{ id: 'all', label: 'Todos los recursos' }, { id: 'failed', label: 'Con errores' }, { id: 'unused', label: 'Sin utilizar' }],
      },
    ],
  },
  {
    id: 'results',
    label: 'Resultados',
    icon: 'publications',
    items: [
      { label: 'Resultados', path: '/studio/results', icon: 'publications', hint: 'Cada publicación: publica ya, reintenta, cancela o retira.' },
      { label: 'Search Console', path: '/studio/search-console', icon: 'activity', hint: 'Clics, impresiones, CTR y posición en Google.' },
      { label: 'Oportunidades SEO', path: '/studio/seo-opportunities', icon: 'competency', hint: 'Qué mejorar o crear, con qué datos y con cuánta confianza.' },
      {
        label: 'Trabajos en segundo plano', path: '/studio/activity', icon: 'activity',
        sections: [{ id: 'active', label: 'En curso' }, { id: 'history', label: 'Historial' }, { id: 'failed', label: 'Fallidos' }],
      },
    ],
  },
  {
    id: 'advanced',
    label: 'Avanzado',
    icon: 'layers',
    end: true,
    items: [
      {
        label: 'Inteligencia del sitio', path: '/studio/site-intelligence', icon: 'scan', heading: 'Inteligencia SEO', hint: 'Qué se sabe del sitio, cómo va en Google y qué hacer ahora.',
        sections: [
          { id: 'overview', label: 'Resumen' },
          { id: 'keywords', label: 'Palabras clave' },
          { id: 'performance', label: 'Rendimiento' },
          { id: 'profile', label: 'Perfil y estrategia' },
          { id: 'pillars', label: 'Pilares y brechas' },
          { id: 'seo', label: 'Salud técnica' },
          { id: 'crawl', label: 'Páginas y rastreo' },
        ],
      },
      {
        label: 'Competidores', path: '/studio/competitors', icon: 'globe', heading: 'Inteligencia SEO', hint: 'Con quién compites y qué cubren que tú no.',
        sections: [
          { id: 'shortlist', label: 'Competidores' },
          { id: 'coverage', label: 'Cobertura temática' },
          { id: 'opportunities', label: 'Huecos de contenido' },
        ],
      },
      { label: 'Investigación SEO', path: '/studio/seo-research', icon: 'search', heading: 'Inteligencia SEO', hint: 'Qué se investiga, por qué y cuánta asignación queda.' },
      {
        label: 'Fuentes', path: '/studio/sources', icon: 'sources', heading: 'Fuentes y noticias',
        sections: [
          { id: 'sources', label: 'Fuentes activas', aliases: ['active'] },
          { id: 'recommendations', label: 'Recomendadas', aliases: ['recommended'] },
          { id: 'add', label: 'Añadir fuente' },
          { id: 'evidence', label: 'Evidencias' },
          { id: 'settings', label: 'Diagnósticos y paquetes', aliases: ['technical'] },
        ],
      },
      {
        label: 'Bandeja', path: '/studio/inbox', icon: 'inbox', heading: 'Fuentes y noticias',
        sections: [{ id: 'inbox', label: 'Historias', aliases: ['stories'] }, { id: 'clusters', label: 'Clústeres' }],
      },
    ],
  },
  {
    id: 'profile',
    label: 'Perfil',
    icon: 'user',
    hidden: true,
    items: [{ label: 'Perfil', path: '/studio/profile', icon: 'user' }],
  },
  {
    id: 'settings',
    label: 'Configuración',
    icon: 'settings',
    end: true,
    items: [
      {
        label: 'Sitios', path: '/studio/settings/sites', icon: 'globe', heading: 'Negocio y contenido',
        sections: [{ id: 'list', label: 'Sitios y destinos' }, { id: 'defaults', label: 'Identidad del sitio' }],
      },
      {
        label: 'Escritura', path: '/studio/settings/writing', icon: 'edit',
        sections: [
          { id: 'rules', label: 'Instrucciones' },
          { id: 'structure', label: 'Estructura y enlaces' },
          { id: 'visuals', label: 'Visuales' },
          { id: 'ctas', label: 'Llamadas a la acción' },
          { id: 'business', label: 'Negocio y ofertas' },
          { id: 'brand', label: 'Marca y aviso' },
        ],
      },
      {
        label: 'SEO del sitio', path: '/studio/settings/seo', icon: 'search', hint: 'Objetivos, mercados, temas, investigación y Search Console.',
        sections: [{ id: 'business', label: 'Negocio y temas' }, { id: 'research', label: 'Investigación' }, { id: 'data', label: 'Search Console' }, { id: 'optimization', label: 'Prioridades de mejora' }],
      },
      {
        label: 'Modo y ritmo', path: '/studio/automation', icon: 'automation', heading: 'Automatización e integraciones',
        sections: [{ id: 'mode', label: 'Modos de trabajo' }, { id: 'plan', label: 'Plan del mes' }, { id: 'schedule', label: 'Calendario y volumen' }, { id: 'safety', label: 'Seguridad y recuperación' }],
      },
      {
        label: 'Conexiones', path: '/studio/connections', icon: 'connections',
        sections: [{ id: 'dest', label: 'Destinos' }, { id: 'status', label: 'Verificación y credenciales' }],
      },
      {
        label: 'Descubrimiento web', path: '/studio/settings/discovery', icon: 'sources',
        sections: [{ id: 'policy', label: 'Política' }, { id: 'quality', label: 'Calidad y límites' }],
      },
      {
        label: 'Herramientas del asistente', path: '/studio/competencies', icon: 'competency',
        sections: [{ id: 'tools', label: 'Competencias' }, { id: 'runs', label: 'Ejecuciones' }],
      },
    ],
  },
  {
    // Administration mode: entered from the account menu, only for people who can manage the workspace.
    id: 'admin',
    label: 'Administración',
    icon: 'lock',
    hidden: true,
    items: [
      {
        label: 'Personas', path: '/studio/settings/team', icon: 'user', heading: 'Equipo y seguridad', permissions: ['users.manage'],
        sections: [{ id: 'members', label: 'Miembros' }, { id: 'invites', label: 'Invitaciones' }],
      },
      {
        label: 'Roles y permisos', path: '/studio/settings/roles', icon: 'lock', heading: 'Equipo y seguridad', permissions: ['roles.manage', 'users.manage'],
        sections: [{ id: 'library', label: 'Roles del workspace' }, { id: 'matrix', label: 'Matriz de permisos' }, { id: 'simulate', label: 'Simular acceso' }],
      },
      {
        label: 'Salud del sistema', path: '/studio/operations', icon: 'operations', heading: 'Sistema', permissions: ['workspace.manage'],
        sections: [
          { id: 'overview', label: 'Estado general', aliases: ['production', 'failures', 'audit'] },
          { id: 'queues', label: 'Workers y colas', aliases: ['workers'] },
          { id: 'costs', label: 'Presupuestos y costes', aliases: ['cost'] },
        ],
      },
      {
        label: 'Administración global', path: '/studio/admin', icon: 'settings', heading: 'Sistema', platformAdminOnly: true,
        sections: [
          { id: 'tenants', label: 'Workspaces', path: '/studio/admin/workspaces' },
          { id: 'providers', label: 'Proveedores IA', path: '/studio/admin/ai' },
          { id: 'seo', label: 'Operaciones SEO', path: '/studio/admin/seo' },
          { id: 'usage', label: 'Uso global', path: '/studio/admin/overview' },
        ],
      },
    ],
  },
];

/** Admin items this person can open; an empty list means no administration mode. */
export function adminItems(permissions: readonly string[], isPlatformAdmin = false): StudioNavItem[] {
  return STUDIO_NAV.find((group) => group.id === 'admin')!.items.filter((item) => canSeeNavItem(item, permissions, isPlatformAdmin));
}

export function canSeeNavItem(item: StudioNavItem, permissions: readonly string[], isPlatformAdmin = false): boolean {
  return (!item.permissions || item.permissions.some((permission) => permissions.includes(permission))) &&
    (!item.platformAdminOnly || isPlatformAdmin);
}

/** Longest nav path that prefixes the URL, so /studio/content/new still lights up Articles. */
export function activeNavItem(url: string): { group: StudioNavGroup; item: StudioNavItem } | null {
  const path = url.split(/[?#]/, 1)[0];
  let best: { group: StudioNavGroup; item: StudioNavItem } | null = null;
  let bestBase = '';
  for (const group of STUDIO_NAV) {
    for (const item of group.items) {
      for (const base of [item.path, ...(item.also ?? [])]) {
        if ((path === base || path.startsWith(base + '/')) && base.length > bestBase.length) {
          best = { group, item };
          bestBase = base;
        }
      }
    }
  }
  return best;
}

/** True for the item's own page (or one of its `also` pages), not for its sub-pages. */
export const isItemPage = (item: StudioNavItem, path: string) => path === item.path || !!item.also?.includes(path);

export function sectionFor(path: string, tab: string | null | undefined, view?: string | null): string {
  const sections = STUDIO_NAV.flatMap((group) => group.items).find((item) => item.path === path)?.sections ?? [];
  return sections.find((section) => section.queryParam === 'view' && section.id === view)?.id
    ?? sections.find((section) => !section.queryParam && (section.id === tab || (tab && section.aliases?.includes(tab))))?.id
    ?? sections.find((section) => !section.queryParam)?.id ?? '';
}
