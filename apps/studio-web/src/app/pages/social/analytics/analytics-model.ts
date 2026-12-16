import type { AnalyticsGroupBy, MetricCell, OptimizationMode, OptimizationStatus } from '../../../models/social-engine.models';
import { METRIC_LABELS, METRIC_STATUS_LABELS } from '../../../components/social/social-labels';

export const PERIODS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 7, label: 'Últimos 7 días' }, { days: 30, label: 'Últimos 30 días' }, { days: 90, label: 'Últimos 90 días' },
];

export const GROUP_LABELS: Record<AnalyticsGroupBy, string> = {
  channel: 'Red', campaign: 'Campaña', intent: 'Intención', format: 'Formato', pillar: 'Pilar de contenido', prompt_version: 'Versión del prompt',
  audience: 'Audiencia', hour: 'Hora del día', weekday: 'Día de la semana', cta: 'Llamada a la acción', objective: 'Objetivo',
};

/** Metrics the server can send that the shared table does not name. */
export const EXTRA_METRIC_LABELS: Record<string, string> = { website_visits: 'Visitas a la web', follower_growth: 'Seguidores nuevos' };
export const metricLabel = (key: string): string => METRIC_LABELS[key] ?? EXTRA_METRIC_LABELS[key] ?? key;

/** Columns in a stable order: the known ones first, then whatever else the server sent. */
export function metricColumns(groups: ReadonlyArray<{ metrics: Record<string, MetricCell> }>): string[] {
  const keys = new Set(groups.flatMap((g) => Object.keys(g.metrics)));
  const order = [...Object.keys(METRIC_LABELS), ...Object.keys(EXTRA_METRIC_LABELS)];
  return [...order.filter((k) => keys.has(k)), ...[...keys].filter((k) => !order.includes(k))];
}

/** The number a cell shows. Null when there is no number: the caller then shows the status, never a zero. */
export function formatValue(key: string, cell: MetricCell | undefined): string | null {
  if (!cell || cell.value === null || cell.status === 'unavailable') return null;
  if (key === 'engagement_rate') return `${(cell.value * 100).toLocaleString('es-ES', { maximumFractionDigits: 1 })} %`;
  return cell.value.toLocaleString('es-ES', { maximumFractionDigits: 1 });
}

/** Status label to show next to a figure; none for a plain measured one. */
export const statusTag = (cell: MetricCell | undefined): string | null => (!cell ? METRIC_STATUS_LABELS.unavailable : cell.status === 'measured' ? null : METRIC_STATUS_LABELS[cell.status]);

/** Bar length 0..100 against the largest figure of the column; none when the figure is unknown. */
export function barPercent(key: string, groups: ReadonlyArray<{ metrics: Record<string, MetricCell> }>, index: number): number | null {
  const cell = groups[index]?.metrics[key];
  if (!cell || cell.value === null || cell.status === 'unavailable') return null;
  const max = Math.max(0, ...groups.map((g) => { const c = g.metrics[key]; return c && c.value !== null && c.status !== 'unavailable' ? c.value : 0; }));
  return max > 0 ? Math.round((cell.value / max) * 100) : 0;
}

export const OPTIMIZATION_MODE_LABELS: Record<OptimizationMode, string> = {
  disabled: 'Desactivado', recommend: 'Solo recomendaciones', approval: 'Con tu aprobación', autonomous: 'Automático dentro de los límites',
};
export const OPTIMIZATION_MODE_HINTS: Record<OptimizationMode, string> = {
  disabled: 'No se propone ningún cambio.',
  recommend: 'Se te muestran propuestas y no se cambia nada.',
  approval: 'Se te muestran propuestas y se aplican cuando tú las aceptas.',
  autonomous: 'Se aplican solas, con un cambio pequeño y siempre dentro de los límites de la estrategia.',
};
export const OPTIMIZATION_STATUS_LABELS: Record<OptimizationStatus, string> = {
  recommended: 'Recomendación', pending: 'Pendiente de tu decisión', applied: 'Aplicada', rejected: 'Rechazada', expired: 'Caducada',
};
export const DIMENSION_LABELS: Record<string, string> = { intents: 'Intenciones', pillars: 'Pilares de contenido', formats: 'Formatos' };
/** Only these can still be decided. */
export const isDecidable = (status: string): boolean => status === 'pending' || status === 'recommended';

/** Weight as a share of the whole dimension, e.g. 0.25 -> "25 %". */
export const asShare = (weight: number, total: number): string => (total > 0 ? `${Math.round((weight / total) * 100)} %` : '—');
