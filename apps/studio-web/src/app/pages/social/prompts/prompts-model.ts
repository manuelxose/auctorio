import type { PromptVersionStatus, SocialChannel, SocialSurface, SocialSurfaceId } from '../../../models/social-engine.models';

/** One row of GET /v2/social/prompts: a social prompt with all its versions (templates included) and assignments. */
export type LibraryVersion = {
  id: string; versionNumber: number; status: PromptVersionStatus; notes: string | null;
  systemTemplate: string | null; userTemplate: string; approvedAt: string | null; createdAt: string;
};
export type AssignmentLevel = 'tenant' | 'site' | 'channel' | 'campaign';
export type LibraryAssignment = {
  id: string; surface: SocialSurfaceId; versionId: string; assignmentKey: string; level: AssignmentLevel;
  siteId: string | null; channel: SocialChannel | null; campaignId: string | null;
  format: string | null; intent: string | null; audience: string | null;
};
export type LibraryPreset = {
  id: string; key: string; name: string; surface: SocialSurfaceId; scope: 'global' | 'site'; siteId: string | null;
  versions: LibraryVersion[]; assignments: LibraryAssignment[];
};

/** Surfaces grouped by what they do, in the order a post goes through them. */
export const SURFACE_GROUPS: ReadonlyArray<{ id: string; label: string; surfaces: readonly SocialSurfaceId[] }> = [
  { id: 'plan', label: 'Buscar temas y planificar', surfaces: ['social_topic_discovery', 'social_editorial_planning', 'social_content_selection', 'social_intent_selection'] },
  { id: 'write', label: 'Escribir las publicaciones', surfaces: ['social_post', 'social_thread', 'social_carousel', 'social_adaptation', 'social_cta', 'social_image'] },
  { id: 'review', label: 'Revisar y corregir', surfaces: ['social_quality_review', 'social_repair'] },
  { id: 'learn', label: 'Aprender de los resultados', surfaces: ['social_performance_analysis', 'social_scheduling', 'social_strategy_optimization'] },
];

export const VERSION_STATUS_LABELS: Record<PromptVersionStatus, string> = { draft: 'Borrador', approved: 'Publicada', deprecated: 'Retirada' };
export const VERSION_STATUS_TONES: Record<PromptVersionStatus, 'info' | 'success' | 'neutral'> = { draft: 'info', approved: 'success', deprecated: 'neutral' };

export const LEVEL_LABELS: Record<AssignmentLevel, string> = {
  tenant: 'Todo el espacio de trabajo', site: 'Un sitio', channel: 'Una red de un sitio', campaign: 'Una campaña',
};

/** What applies to a post, in the order the server looks: campaign, site and network, site, workspace, built-in text. */
export type PromptCombination = { siteId: string; channel?: SocialChannel | null; campaignId?: string | null; format?: string | null; intent?: string | null; audience?: string | null };

const SELECTORS = ['format', 'intent', 'audience'] as const;
const LEVELS: readonly AssignmentLevel[] = ['campaign', 'channel', 'site', 'tenant'];

const atLevel = (a: LibraryAssignment, c: PromptCombination): AssignmentLevel | null => {
  if (a.level === 'campaign') return c.campaignId && a.campaignId === c.campaignId ? 'campaign' : null;
  if (a.level === 'channel') return a.siteId === c.siteId && c.channel && a.channel === c.channel ? 'channel' : null;
  if (a.level === 'site') return a.siteId === c.siteId ? 'site' : null;
  return 'tenant';
};

const selectorCount = (a: LibraryAssignment) => SELECTORS.filter((key) => a[key]).length;

/**
 * The assignment that wins for a combination, or null when the built-in text applies. Same rule as the server:
 * only published versions count, a selector the assignment names must match, and inside a level more selectors win.
 */
export function winningAssignment(assignments: readonly LibraryAssignment[], published: ReadonlySet<string>, combo: PromptCombination): LibraryAssignment | null {
  for (const level of LEVELS) {
    const matches = assignments
      .filter((a) => published.has(a.versionId) && atLevel(a, combo) === level && SELECTORS.every((key) => !a[key] || a[key] === (combo[key] ?? null)))
      .sort((a, b) => selectorCount(b) - selectorCount(a) || a.assignmentKey.localeCompare(b.assignmentKey));
    if (matches[0]) return matches[0];
  }
  return null;
}

/** The surface list entry a person sees: the surface plus the custom assignments that exist for it. */
export function surfaceState(surface: Pick<SocialSurface, 'available'>, presets: readonly LibraryPreset[]): 'unavailable' | 'custom' | 'default' {
  if (!surface.available) return 'unavailable';
  return presets.some((preset) => preset.assignments.length) ? 'custom' : 'default';
}

/** Text with `{{name}}` put in place of the selection. Returns the new text and where the caret goes. */
export function insertVariable(text: string, name: string, start: number, end: number): { text: string; caret: number } {
  const token = `{{${name}}}`;
  const from = Math.min(Math.max(start, 0), text.length);
  const to = Math.min(Math.max(end, from), text.length);
  return { text: text.slice(0, from) + token + text.slice(to), caret: from + token.length };
}
