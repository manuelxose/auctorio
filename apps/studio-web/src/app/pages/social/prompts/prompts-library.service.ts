import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { STUDIO_ORIGIN } from '../../../infrastructure/http/studio-origin.token';
import type { LibraryPreset } from './prompts-model';

/** GET /v2/social/prompts: the social prompts with versions, templates and assignments in one call. */
@Injectable({ providedIn: 'root' })
export class PromptsLibraryService {
  private readonly http = inject(HttpClient);
  private readonly url = `${inject(STUDIO_ORIGIN)}/studio/api/backend/v2/social/prompts`;

  list(): Observable<{ items: LibraryPreset[] }> {
    return this.http.get<{ items: LibraryPreset[] }>(this.url);
  }
}
