/**
 * Output-token cap for long-form generation. Writers return a JSON envelope (HTML body, claims, SEO), so a tight
 * cap truncates the JSON mid-string. Shared by the production pipeline and the text worker.
 */
export function writerMaxTokens(targetWordMax: number): number {
  return Math.min(8000, Math.max(3000, Math.round(targetWordMax * 5)));
}
