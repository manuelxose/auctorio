import { SOCIAL_BASE_EN } from './base';
import { SOCIAL_OVERVIEW_EN } from './overview';
import { SOCIAL_POSTS_EN } from './posts';
import { SOCIAL_PROMPTS_EN } from './prompts';
import { REASONS_EN } from './reasons';
import { SOCIAL_STRATEGY_EN } from './strategy';

/** Merged into the Studio dictionary by StudioI18nService.load(). */
export const SOCIAL_EN: Record<string, string> = { ...SOCIAL_BASE_EN, ...SOCIAL_OVERVIEW_EN, ...SOCIAL_POSTS_EN, ...SOCIAL_STRATEGY_EN, ...SOCIAL_PROMPTS_EN, ...REASONS_EN };

export { REASON_PATTERNS_EN } from './reasons';
