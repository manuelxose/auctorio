export const STUDIO_LANG_KEY = 'auctorio.studio.lang';

/** Locale for Studio dates and numbers. Read once: switching language reloads the page. */
export function studioLocale(): string {
  return typeof localStorage !== 'undefined' && localStorage.getItem(STUDIO_LANG_KEY) === 'en' ? 'en-US' : 'es-ES';
}
