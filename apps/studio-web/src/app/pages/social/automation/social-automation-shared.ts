import type { ConfirmService } from '../../../services/confirm.service';
import { apiErrorMessage } from '../../../services/api-error';
import type { ChannelMode, EffectiveChannelPolicy } from '../../../models/social-engine.models';

/** Every mode a channel can be set to, in the order shown. */
export const MODE_OPTIONS: readonly ChannelMode[] = ['inherit', 'disabled', 'manual', 'assisted', 'autopilot'];

/** The server's message of a failed request (Spanish), or a generic one. */
export const httpMessage = (error: unknown): string =>
  apiErrorMessage(error, 'No se pudo completar la acción. Inténtalo de nuevo.');

/** Autopilot publishes with no review, so a person must say yes first. */
export const confirmAutopilot = (confirm: ConfirmService): Promise<boolean> =>
  confirm.confirm({
    title: 'Activar el piloto automático',
    message: 'Las publicaciones saldrán sin que nadie las revise antes. Puedes volver a un modo con aprobación cuando quieras.',
    confirmLabel: 'Activar el piloto automático',
    danger: true,
  });

/** What a channel does right now, in one sentence. Nothing without a working account claims to publish. */
export function channelState(channel: EffectiveChannelPolicy): string {
  if (channel.effectiveMode === 'disabled') return 'Está desactivada.';
  if (!channel.accountConnected) return 'No publica: no hay cuenta conectada.';
  if (!channel.accountOperational || channel.publicationBlocked) return 'No puede publicar ahora.';
  if (channel.publicationAuthorized && channel.effectiveMode === 'autopilot') return 'Publica sola, sin revisión.';
  if (channel.publicationAuthorized && channel.effectiveMode === 'assisted') return 'Publica lo que tú apruebes.';
  return 'No publica por su cuenta.';
}
