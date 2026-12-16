import { apiErrorMessage } from '../../services/api-error';
/** Plain Spanish for the error codes the social routes answer; anything else falls back to what the server said or `fallback`. */
const ERRORS: Record<string, string> = {
  plan_item_started: 'Esta publicación ya está en marcha. Edítala desde Publicaciones.',
  plan_item_not_found: 'Ese hueco del plan ya no existe.',
  invalid_topic: 'El tema es obligatorio y admite hasta 280 caracteres.',
  invalid_brief: 'El resumen admite hasta 4000 caracteres.',
  invalid_url: 'El enlace debe empezar por http:// o https://.',
  invalid_scheduledFor: 'La fecha y la hora no son válidas.',
  invalid_overrides: 'Alguno de los ajustes no es válido.',
  channel_blocked: 'Esta red está desactivada o detenida por la parada de emergencia.',
  format_unsupported: 'La cuenta conectada no puede publicar ese formato.',
  post_not_started: 'No se pudo empezar a escribir la publicación.',
};

export function socialErrorMessage(error: unknown, fallback: string): string {
  const message = apiErrorMessage(error, '');
  if (!message) return fallback;
  const code = Object.keys(ERRORS).find((key) => message.startsWith(key));
  return code ? ERRORS[code] : message;
}
