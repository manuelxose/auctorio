import { PATTERNS_ES } from './studio-i18n.patterns';
import { compilePatterns, translatePattern } from './studio-i18n.service';

describe('backend message patterns', () => {
  const patterns = compilePatterns(PATTERNS_ES);

  it('translates a message with figures and keeps them', () => {
    expect(translatePattern(patterns, 'SEO title is 82 characters (35–70).')).toBe('El título SEO tiene 82 caracteres (35–70).');
    expect(translatePattern(patterns, '1450 words; target 1500–2500.')).toBe('1450 palabras; objetivo 1500–2500.');
    expect(translatePattern(patterns, 'Primary keyword «guía tv» is missing from the article.')).toBe('La palabra clave principal «guía tv» no aparece en el artículo.');
  });

  it('leaves unknown text alone', () => {
    expect(translatePattern(patterns, 'Something else entirely.')).toBeNull();
  });
});
