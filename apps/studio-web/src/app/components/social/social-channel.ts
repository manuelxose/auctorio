import { inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { map } from 'rxjs';
import type { SocialChannel } from '../../models/social-engine.models';

/** Query parameter that holds the channel on every page of the social area (the publications page keeps its own `tab`). */
export const SOCIAL_CHANNEL_PARAM = 'channel';
export const SOCIAL_CHANNELS: readonly SocialChannel[] = ['instagram', 'x', 'facebook'];

export const parseSocialChannel = (value: string | null | undefined): SocialChannel | null =>
  value === 'x' || value === 'instagram' || value === 'facebook' ? value : null;

/** The channel in the query string, or null when it holds none. Call in an injection context. */
export function socialChannelFromRoute(): Signal<SocialChannel | null> {
  const route = inject(ActivatedRoute);
  return toSignal(route.queryParamMap.pipe(map((params) => parseSocialChannel(params.get(SOCIAL_CHANNEL_PARAM)))), {
    initialValue: parseSocialChannel(route.snapshot.queryParamMap.get(SOCIAL_CHANNEL_PARAM)),
  });
}
