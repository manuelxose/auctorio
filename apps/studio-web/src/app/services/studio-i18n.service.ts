import { DOCUMENT, isPlatformBrowser, registerLocaleData } from '@angular/common';
import { Injectable, PLATFORM_ID, Pipe, type PipeTransform, inject, signal } from '@angular/core';
import { STUDIO_LANG_KEY as LANG_KEY } from './studio-locale';

export type StudioLang = 'es' | 'en';

/**
 * Studio UI language. Spanish is the source text and the dictionary key; English
 * comes from STUDIO_EN and falls back to the Spanish source when a string is missing.
 * `{name}` placeholders are filled from params.
 */
@Injectable({ providedIn: 'root' })
export class StudioI18nService {
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly document = inject(DOCUMENT);
  readonly lang = signal<StudioLang>(this.initial());
  private readonly dict = signal<{ en: Record<string, string>; es: Record<string, string> } | null>(null);

  constructor() {
    active = this;
  }

  /** Loads the dictionaries (a lazy chunk, kept out of the public site's bundle). The studio route waits for it. */
  load(): Promise<true> {
    if (this.dict()) return Promise.resolve(true);
    return Promise.all([import('./studio-i18n.en'), import('./studio-i18n.pages'), import('./studio-i18n.patterns'), import('@angular/common/locales/es'), import('./i18n-social')]).then(([core, pages, patterns, es, social]) => {
      registerLocaleData(es.default);
      this.patterns = compilePatterns(patterns.PATTERNS_ES);
      this.patternsEn = compilePatterns(social.REASON_PATTERNS_EN);
      this.dict.set({ en: { ...pages.PAGES_EN, ...social.SOCIAL_EN, ...core.STUDIO_EN }, es: pages.PAGES_ES });
      return true as const;
    });
  }

  t(source: string, params?: Record<string, string | number | null | undefined>): string {
    // Sources are mostly Spanish; older pages still hold English sources, translated back via PAGES_ES.
    const dict = this.dict();
    let text = (dict && dict[this.lang()][source]) ?? (dict ? (this.lang() === 'es' ? this.fromPattern(source) : this.fromPatternEn(source)) : null) ?? source;
    if (params) for (const [key, value] of Object.entries(params)) text = text.replaceAll(`{${key}}`, String(value ?? ''));
    return text;
  }

  private patterns: Pattern[] = [];
  private patternsEn: Pattern[] = [];
  private readonly matched = new Map<string, string | null>();

  /** Backend messages with figures inside, e.g. "SEO title is 82 characters (35–70)." */
  private fromPattern(source: string): string | null {
    if (!this.matched.has(source)) this.matched.set(source, translatePattern(this.patterns, source));
    return this.matched.get(source)!;
  }

  /** The sentences the server writes in Spanish about a post, with figures inside; each hole is translated on its own. */
  private fromPatternEn(source: string): string | null {
    for (const { re, names, text } of this.patternsEn) {
      const match = re.exec(source);
      if (match) return names.reduce((out, name, i) => out.replaceAll(`{${name}}`, this.t(match[i + 1])), text);
    }
    return null;
  }

  set(lang: StudioLang): void {
    this.lang.set(lang);
    this.apply();
    if (!this.browser) return;
    localStorage.setItem(LANG_KEY, lang);
    // Date and number pipes read LOCALE_ID once, so a reload puts every format in the new language.
    this.document.defaultView?.location.reload();
  }

  toggle(): void {
    this.set(this.lang() === 'es' ? 'en' : 'es');
  }

  /** Keeps <html lang> in step so screen readers pronounce the UI in its language. */
  apply(): void {
    this.document.documentElement.lang = this.lang();
  }

  private initial(): StudioLang {
    // Spanish until the person picks English: it is the source language and what teams use today.
    return this.browser && localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'es';
  }
}

type Pattern = { re: RegExp; names: string[]; text: string };

export function compilePatterns(map: Record<string, string>): Pattern[] {
  return Object.entries(map).map(([source, text]) => {
    const names: string[] = [];
    const body = source.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? (names.push(part), '(.+?)') : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
    return { re: new RegExp(`^${body}$`), names, text };
  });
}

export function translatePattern(patterns: Pattern[], source: string): string | null {
  for (const { re, names, text } of patterns) {
    const match = re.exec(source);
    if (match) return names.reduce((out, name, i) => out.replaceAll(`{${name}}`, match[i + 1]), text);
  }
  return null;
}

let active: StudioI18nService | null = null;
/** For strings built in TypeScript (toasts, confirms): `tr('Borrar {name}?', { name })`. */
export function tr(source: string, params?: Record<string, string | number | null | undefined>): string {
  return active ? active.t(source, params) : Object.entries(params ?? {}).reduce((text, [key, value]) => text.replaceAll(`{${key}}`, String(value ?? '')), source);
}

/** `{{ 'Guardar' | t }}`. Impure so a language switch re-renders; the lookup is a map read. */
@Pipe({ name: 't', standalone: true, pure: false })
export class TPipe implements PipeTransform {
  private readonly i18n = inject(StudioI18nService);
  transform(source: string | null | undefined, params?: Record<string, string | number | null | undefined>): string {
    return source ? this.i18n.t(source, params) : '';
  }
}
