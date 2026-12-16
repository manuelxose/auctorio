import type {
  BlockerCode,
  BlockerSeverity,
  ChannelMode,
  DecisionKind,
  MetricStatus,
  SocialBlocker,
  SocialChannel,
  SocialContentType,
} from '../../models/social-engine.models';

/** An id nobody gave a name (a strategy pillar or audience slug) read as words: "casos-de-clientes" becomes "Casos de clientes". */
const humanize = (id: string): string => (/^[a-z0-9]+([-_][a-z0-9]+)*$/.test(id) ? id.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase()) : id);

/**
 * Spanish labels of the social area. They are source text: show them with the `t` pipe or tr().
 * An id the table does not know (a custom objective or intent) comes back as written.
 */
export const labelOf = (labels: Readonly<Record<string, string>>, id: string | null | undefined): string => (id ? labels[id] ?? humanize(id) : '');

export const CHANNEL_LABELS: Record<SocialChannel, string> = { x: 'X', instagram: 'Instagram', facebook: 'Facebook' };

export const MODE_LABELS: Record<ChannelMode, string> = {
  inherit: 'Como el sitio',
  disabled: 'Desactivada',
  manual: 'Manual',
  assisted: 'Asistida',
  autopilot: 'Piloto automático',
};

/** One plain sentence per mode: what the person does and what Auctorio does. */
export const MODE_HINTS: Record<ChannelMode, string> = {
  inherit: 'Usa el mismo modo que el resto del sitio.',
  disabled: 'La red está apagada: no se prepara ni se publica nada.',
  manual: 'Tú escribes, apruebas y publicas. Auctorio no hace nada solo.',
  assisted: 'Auctorio planifica y escribe borradores. Tú los apruebas y salen a su hora.',
  autopilot: 'Auctorio planifica, escribe, aprueba lo que pasa el control de calidad y publica.',
};

export type BadgeTone = 'brand' | 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'outline';
export const MODE_TONES: Record<ChannelMode, BadgeTone> = { inherit: 'outline', disabled: 'neutral', manual: 'info', assisted: 'warning', autopilot: 'success' };

export const SEVERITY_LABELS: Record<BlockerSeverity, string> = {
  all: 'Impide publicar',
  automation: 'Frena la automatización',
  info: 'Aviso',
};
/** Most serious first. */
export const SEVERITY_ORDER: readonly BlockerSeverity[] = ['all', 'automation', 'info'];

/** Page that fixes the cause of a blocker; codes with no fix a person can make have none. */
export type BlockerFix = { label: string; path: string };
const CONNECTIONS: BlockerFix = { label: 'Revisar la conexión', path: '/studio/connections' };
const AUTOMATION: BlockerFix = { label: 'Cambiar el modo', path: '/studio/social/automation' };
const STRATEGY: BlockerFix = { label: 'Ajustar el presupuesto y los límites', path: '/studio/social/strategy' };
const POSTS: BlockerFix = { label: 'Ir a las publicaciones', path: '/studio/social' };

export const BLOCKER_FIXES: Partial<Record<BlockerCode, BlockerFix>> = {
  account_missing: CONNECTIONS,
  account_disabled: CONNECTIONS,
  account_expired: CONNECTIONS,
  account_permissions: CONNECTIONS,
  account_error: CONNECTIONS,
  credentials_missing: CONNECTIONS,
  capability_unsupported: CONNECTIONS,
  emergency_stop: AUTOMATION,
  global_paused: AUTOMATION,
  channel_disabled: AUTOMATION,
  channel_manual: AUTOMATION,
  policy_review_pending: AUTOMATION,
  budget_exhausted: STRATEGY,
  daily_quota_reached: STRATEGY,
  hourly_quota_reached: STRATEGY,
  awaiting_approval: POSTS,
};
export const blockerFix = (blocker: Pick<SocialBlocker, 'code'>): BlockerFix | null => BLOCKER_FIXES[blocker.code] ?? null;

/** Blockers grouped by severity, most serious first; empty groups are left out. */
export function groupBlockers(blockers: readonly SocialBlocker[]): Array<{ severity: BlockerSeverity; items: SocialBlocker[] }> {
  return SEVERITY_ORDER.map((severity) => ({ severity, items: blockers.filter((item) => item.severity === severity) })).filter((group) => group.items.length);
}

export const OBJECTIVE_LABELS: Record<string, string> = {
  traffic: 'Tráfico', authority: 'Autoridad', awareness: 'Notoriedad', engagement: 'Interacción', growth: 'Crecimiento',
  community: 'Comunidad', leads: 'Captación', conversion: 'Conversión', retention: 'Fidelización',
};

export const INTENT_LABELS: Record<string, string> = {
  educational: 'Educativa', informational: 'Informativa', entertaining: 'Entretenida', persuasive: 'Persuasiva', commercial: 'Comercial',
  conversational: 'Conversacional', inspirational: 'Inspiracional', news: 'Noticia', comparative: 'Comparativa', storytelling: 'Narrativa',
};

export const FORMAT_LABELS: Record<SocialContentType, string> = {
  x_post: 'Post de X',
  x_thread: 'Hilo de X',
  instagram_caption: 'Pie de foto de Instagram',
  instagram_story: 'Historia de Instagram',
  instagram_carousel: 'Carrusel de Instagram',
  facebook_post: 'Post de Facebook',
  social_post: 'Post genérico',
};

export const ORIGIN_LABELS: Record<string, string> = {
  article: 'Artículo', original: 'Idea original', evergreen: 'Contenido de fondo', news: 'Noticia', campaign: 'Campaña',
  series: 'Serie', promotion: 'Promoción', repurpose: 'Reaprovechado',
};

export const DECISION_LABELS: Record<DecisionKind, string> = {
  planned: 'Planificada', generated: 'Escrita', edited: 'Editada', regenerated: 'Reescrita', approved: 'Aprobada',
  rejected: 'Rechazada', scheduled: 'Programada', blocked: 'Bloqueada', published: 'Publicada', failed: 'Falló',
};

export const METRIC_STATUS_LABELS: Record<MetricStatus, string> = {
  measured: 'Medido',
  estimated: 'Estimado',
  unavailable: 'No disponible',
  insufficient_data: 'Datos insuficientes',
};

export const METRIC_LABELS: Record<string, string> = {
  impressions: 'Impresiones', reach: 'Alcance', likes: 'Me gusta', comments: 'Comentarios', shares: 'Compartidos',
  saves: 'Guardados', clicks: 'Clics', engagement_rate: 'Interacción',
};
