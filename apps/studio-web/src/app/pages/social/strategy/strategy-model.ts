import { apiErrorMessage } from '../../../services/api-error';
import type { SocialStrategyConfig, SocialStrategyPatch, StrategyLevelName, StrategyProvenance } from '../../../models/social-engine.models';

export type SectionKey = keyof SocialStrategyConfig;
export type FieldKind = 'text' | 'area' | 'int' | 'num' | 'bool' | 'select' | 'list' | 'days' | 'money';
export type Field = { key: string; label: string; kind: FieldKind; hint?: string; options?: ReadonlyArray<readonly [string, string]>; min?: number; max?: number; step?: number };
/** A section edited with plain fields. `key: ''` on its only field means the section itself is the value (languages, regions). */
export type SectionSpec = { key: SectionKey; title: string; hint: string; fields: Field[] };

export const LEVEL_LABELS: Record<StrategyLevelName, string> = {
  tenant: 'Todo el espacio de trabajo',
  site: 'Este sitio',
  channel: 'Una red',
  campaign: 'Una campaña',
};

/** Where an inherited section comes from, as a full sentence so it translates whole. */
export const INHERITED_LABELS: Record<StrategyProvenance, string> = {
  default: 'Heredado: valores iniciales',
  editorial: 'Heredado: ajustes editoriales del sitio',
  settings: 'Heredado: ajustes de redes del sitio',
  tenant: 'Heredado: el espacio de trabajo',
  site: 'Heredado: este sitio',
  channel: 'Heredado: la red',
  campaign: 'Heredado: la campaña',
};

export const SOURCE_LABELS: Record<string, string> = { user: 'Una persona', optimizer: 'El optimizador', restore: 'Una restauración' };

const DAYS: ReadonlyArray<readonly [string, string]> = [['1', 'Lunes'], ['2', 'Martes'], ['3', 'Miércoles'], ['4', 'Jueves'], ['5', 'Viernes'], ['6', 'Sábado'], ['0', 'Domingo']];
export const WEEK_DAYS = DAYS;

/** Sections a beginner answers first. */
export const BASIC_SECTIONS: readonly SectionKey[] = ['objectives', 'audiences', 'pillars', 'voice', 'cadence'];

export const ADVANCED_GROUPS: ReadonlyArray<{ title: string; sections: readonly SectionKey[] }> = [
  { title: 'Qué se publica', sections: ['intents', 'funnel', 'formats', 'origins'] },
  { title: 'Mensaje y lenguaje', sections: ['cta', 'links', 'hashtags', 'mentions', 'languages', 'regions'] },
  { title: 'Originalidad y fuentes', sections: ['originality', 'sources', 'media'] },
  { title: 'Calidad y seguridad', sections: ['quality', 'prohibited', 'brandSafety'] },
  { title: 'Presupuesto y optimización', sections: ['budget', 'optimization'] },
];

const POLICY: ReadonlyArray<readonly [string, string]> = [['always', 'Siempre'], ['sometimes', 'A veces'], ['never', 'Nunca']];

export const SECTION_SPECS: Partial<Record<SectionKey, SectionSpec>> = {
  voice: {
    key: 'voice', title: 'Tono y voz', hint: 'Cómo suena tu marca al escribir.',
    fields: [
      { key: 'tone', label: 'Tono', kind: 'text' },
      { key: 'style', label: 'Estilo', kind: 'text' },
      { key: 'personality', label: 'Personalidad de la marca', kind: 'area' },
    ],
  },
  cadence: {
    key: 'cadence', title: 'Con qué frecuencia', hint: 'Los días y las horas en que se puede publicar y los límites.',
    fields: [
      { key: 'days', label: 'Días de publicación', kind: 'days' },
      { key: 'times', label: 'Horas (una por línea, formato 09:30)', kind: 'list' },
      { key: 'timezone', label: 'Zona horaria (por ejemplo Europe/Madrid)', kind: 'text' },
      { key: 'maxPerDay', label: 'Máximo de posts al día', kind: 'int', min: 1, max: 50 },
      { key: 'maxPerWeek', label: 'Máximo de posts a la semana', kind: 'int', min: 1, max: 350 },
      { key: 'minGapMinutes', label: 'Minutos mínimos entre posts', kind: 'int', min: 0, max: 1440 },
    ],
  },
  cta: {
    key: 'cta', title: 'Llamadas a la acción', hint: 'Frases que invitan a hacer algo. Puedes añadir, cambiar o quitar las tuyas.',
    fields: [
      { key: 'policy', label: 'Cuándo incluir una', kind: 'select', options: POLICY },
      { key: 'options', label: 'Frases posibles (una por línea)', kind: 'list' },
    ],
  },
  links: {
    key: 'links', title: 'Enlaces', hint: 'Cuándo se añade un enlace al contenido.',
    fields: [
      { key: 'policy', label: 'Cuándo incluir un enlace', kind: 'select', options: [['always', 'Siempre'], ['when_useful', 'Cuando sirva'], ['never', 'Nunca']] },
      { key: 'utm', label: 'Marcar los enlaces para medir de dónde llegan las visitas', kind: 'bool' },
    ],
  },
  hashtags: {
    key: 'hashtags', title: 'Etiquetas', hint: 'Cuántas etiquetas usar y cuáles siempre o nunca.',
    fields: [
      { key: 'min', label: 'Mínimo', kind: 'int', min: 0, max: 30 },
      { key: 'max', label: 'Máximo', kind: 'int', min: 0, max: 30 },
      { key: 'always', label: 'Etiquetas fijas (una por línea)', kind: 'list' },
      { key: 'banned', label: 'Etiquetas prohibidas (una por línea)', kind: 'list' },
    ],
  },
  mentions: {
    key: 'mentions', title: 'Menciones', hint: 'Cuentas que se pueden mencionar.',
    fields: [{ key: 'allowed', label: 'Cuentas permitidas (una por línea)', kind: 'list' }],
  },
  languages: {
    key: 'languages', title: 'Idiomas', hint: 'Códigos de idioma, como es o en. Vacío: el del contenido.',
    fields: [{ key: '', label: 'Idiomas (uno por línea)', kind: 'list' }],
  },
  regions: {
    key: 'regions', title: 'Regiones', hint: 'Países o zonas a las que te diriges. Vacío: sin restricción.',
    fields: [{ key: '', label: 'Regiones (una por línea)', kind: 'list' }],
  },
  originality: {
    key: 'originality', title: 'Originalidad', hint: 'Evita repetirte.',
    fields: [
      { key: 'maxSimilarity', label: 'Parecido máximo con posts anteriores (0 a 1)', kind: 'num', min: 0, max: 1, step: 0.05 },
      { key: 'topicCooldownDays', label: 'Días antes de repetir un tema', kind: 'int', min: 0, max: 365 },
      { key: 'crossPostGapHours', label: 'Horas entre redes para el mismo contenido', kind: 'int', min: 0, max: 720 },
    ],
  },
  sources: {
    key: 'sources', title: 'Fuentes', hint: 'Cuánto debe apoyarse cada post en una fuente.',
    fields: [
      { key: 'requireEvidence', label: 'Exigir una fuente que respalde el post', kind: 'bool' },
      { key: 'maxAgeDays', label: 'Antigüedad máxima de la fuente, en días', kind: 'int', min: 1, max: 3650 },
    ],
  },
  media: {
    key: 'media', title: 'Imágenes', hint: 'Si cada post necesita imagen y si se crean solas.',
    fields: [
      { key: 'required', label: 'Todos los posts llevan imagen', kind: 'bool' },
      { key: 'generateImages', label: 'Crear las imágenes automáticamente', kind: 'bool' },
    ],
  },
  quality: {
    key: 'quality', title: 'Calidad mínima', hint: 'Lo que debe cumplir un texto para aprobarse solo.',
    fields: [
      { key: 'minScore', label: 'Puntuación mínima (0 a 100)', kind: 'int', min: 0, max: 100 },
      { key: 'aiReview', label: 'Pedir una revisión adicional con IA (tiene coste)', kind: 'bool' },
    ],
  },
  prohibited: {
    key: 'prohibited', title: 'Prohibido', hint: 'Temas y expresiones que no deben aparecer.',
    fields: [
      { key: 'topics', label: 'Temas prohibidos (uno por línea)', kind: 'list' },
      { key: 'expressions', label: 'Expresiones prohibidas (una por línea)', kind: 'list' },
    ],
  },
  brandSafety: {
    key: 'brandSafety', title: 'Seguridad de marca', hint: 'Reglas que un post debe respetar siempre.',
    fields: [{ key: 'rules', label: 'Reglas (una por línea)', kind: 'list' }],
  },
  budget: {
    key: 'budget', title: 'Presupuesto', hint: 'Límites propios de gasto en IA para redes. Vacío: sin límite propio; los del espacio de trabajo se aplican siempre.',
    fields: [
      { key: 'dailyUsd', label: 'Máximo al día (USD)', kind: 'money' },
      { key: 'monthlyUsd', label: 'Máximo al mes (USD)', kind: 'money' },
      { key: 'maxTokensPerPost', label: 'Longitud máxima de trabajo por post (tokens)', kind: 'int', min: 100, max: 32000 },
    ],
  },
  optimization: {
    key: 'optimization', title: 'Optimización automática', hint: 'Cómo puede ajustar el sistema los pesos según los resultados.',
    fields: [
      { key: 'mode', label: 'Qué hace', kind: 'select', options: [['disabled', 'Nada'], ['recommend', 'Solo recomienda'], ['approval', 'Aplica si lo apruebas'], ['autonomous', 'Aplica por su cuenta']] },
      { key: 'minSamples', label: 'Posts medidos antes de proponer cambios', kind: 'int', min: 1, max: 10000 },
      { key: 'cooldownDays', label: 'Días entre cambios', kind: 'int', min: 0, max: 365 },
      { key: 'maxShift', label: 'Cambio máximo por ajuste (0 a 0,5)', kind: 'num', min: 0, max: 0.5, step: 0.05 },
    ],
  },
};

export const SECTION_TITLES: Partial<Record<SectionKey, string>> = {
  objectives: 'Objetivo', audiences: 'A quién te diriges', pillars: 'Temas principales (pilares)', intents: 'Intención de los posts',
  funnel: 'Fase del interés del público', formats: 'Formatos', origins: 'De dónde sale cada post',
};
export const SECTION_HINTS: Partial<Record<SectionKey, string>> = {
  objectives: 'Qué quieres conseguir con tus redes. El principal manda; los secundarios también cuentan.',
  audiences: 'Los públicos a los que escribes. El reparto indica con qué frecuencia se escribe para cada uno.',
  pillars: 'Los temas de los que hablas siempre, con los asuntos que cubre cada uno.',
  intents: 'Qué busca cada post: enseñar, informar, vender, entretener.',
  funnel: 'En qué punto está quien lo lee: descubre, compara o decide.',
  formats: 'Qué tipos de post se crean. Solo se usan los que la red admite. Un peso 0 lo desactiva.',
  origins: 'De dónde sale cada post: un artículo, una idea propia, una noticia, una campaña. Un peso 0 lo desactiva.',
};

export const titleOf = (key: SectionKey): string => SECTION_SPECS[key]?.title ?? SECTION_TITLES[key] ?? key;

/** Weights as whole percentages that add up to 100 (largest remainder). */
export function shares(weights: readonly number[]): number[] {
  const clean = weights.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0));
  const total = clean.reduce((sum, weight) => sum + weight, 0);
  if (!total) return clean.map(() => 0);
  const exact = clean.map((weight) => (weight / total) * 100);
  const floors = exact.map(Math.floor);
  let left = 100 - floors.reduce((sum, value) => sum + value, 0);
  [...exact.keys()].sort((a, b) => exact[b] - Math.floor(exact[b]) - (exact[a] - Math.floor(exact[a]))).forEach((index) => {
    if (left > 0 && clean[index] > 0) { floors[index] += 1; left -= 1; }
  });
  return floors;
}

/** An id from a name: letters, digits, "-" and "_", at most 60, not in `taken`. */
export function slugId(label: string, taken: readonly string[]): string {
  const base = (label.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50)) || 'nuevo';
  let id = base;
  for (let n = 2; taken.includes(id); n += 1) id = `${base}-${n}`;
  return id;
}

export const parseLines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean);

export type StrategyIssue = { section: SectionKey; field: string | null; index: number | null };

/** Reads "invalid_strategy: cadence.times[1]" (the server says which field) into a place on the page; null when it names none. */
export function parseStrategyIssue(message: unknown): StrategyIssue | null {
  const match = /^invalid_strategy: ([A-Za-z]+)(.*)$/.exec(typeof message === 'string' ? message : '');
  if (!match) return null;
  const rest = match[2];
  const field = /\.([A-Za-z]+)/.exec(rest)?.[1] ?? null;
  const index = /\[(\d+)\]/.exec(rest)?.[1];
  return { section: match[1] as SectionKey, field, index: index === undefined ? null : Number(index) };
}

export const errorMessageOf = (error: unknown): string => apiErrorMessage(error, '');

export const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The patch to store at a level: the sections it already had, changed or reset. Never the whole inherited strategy. */
export function withEdit(draft: SocialStrategyPatch, key: SectionKey, value: unknown): SocialStrategyPatch {
  const next: Record<string, unknown> = { ...draft };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next as SocialStrategyPatch;
}
