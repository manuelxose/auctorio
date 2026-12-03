/** Readable message from an API failure; the body is `{ error: { code, message } }`, never pass the object itself to a toast. */
export function apiErrorMessage(error: unknown, fallback = 'Request failed'): string {
  const e = error as { error?: { error?: { message?: unknown } | string; message?: unknown }; message?: unknown } | null;
  const nested = typeof e?.error?.error === 'object' ? e?.error?.error?.message : e?.error?.error;
  for (const candidate of [nested, e?.error?.message]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  return fallback;
}
