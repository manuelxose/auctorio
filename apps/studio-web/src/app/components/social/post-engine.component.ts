import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { catchError, map, of, switchMap } from 'rxjs';
import type { Observable } from 'rxjs';
import type {
  RegenerateInput, SocialBlocker, SocialDecision, SocialDimensions, SocialPostOverrides, SocialRevisions,
} from '../../models/social-engine.models';
import type { SiteSocialPost } from '../../models/studio.models';
import { SocialEngineApiService } from '../../services/social-engine-api.service';
import { TPipe } from '../../services/studio-i18n.service';
import { ToastService } from '../../services/toast.service';
import { BlockerListComponent } from './blocker-list.component';
import { socialErrorMessage } from './post-errors';
import { PostOverridesComponent, mergeOverrides } from './post-overrides.component';
import { PostRegenerateComponent } from './post-regenerate.component';
import { PostVersionsComponent } from './post-versions.component';
import { PostWhyComponent } from './post-why.component';

/** A post as the list returns it: the engine columns come with the row. */
export type EnginePost = SiteSocialPost & { dimensions?: SocialDimensions | null; overrides?: SocialPostOverrides | null };

/** null while loading or when the request failed. */
const load = <T>(source: Observable<T>): Observable<T | null> => source.pipe(catchError(() => of(null)));

/**
 * What the engine knows about one post: what stops it, why it exists and how it was written, its own choices
 * (objective, intent...), rewriting by parts and earlier versions.
 */
@Component({
  selector: 'app-post-engine',
  standalone: true,
  imports: [BlockerListComponent, PostWhyComponent, PostOverridesComponent, PostRegenerateComponent, PostVersionsComponent, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (blockers()?.length) {
      <section class="pe__section" aria-labelledby="pe-blockers">
        <h3 id="pe-blockers" class="pe__title">{{ 'Qué la frena' | t }}</h3>
        <app-blocker-list [blockers]="blockers() ?? []" />
      </section>
    }
    <section class="pe__section" aria-labelledby="pe-why">
      <h3 id="pe-why" class="pe__title">{{ 'Por qué esta publicación' | t }}</h3>
      <app-post-why [dimensions]="post().dimensions ?? null" [decisions]="decisions() ?? []" [failed]="decisions() === null" />
    </section>
    <section class="pe__section" aria-labelledby="pe-choices">
      <h3 id="pe-choices" class="pe__title">{{ 'Ajustes de esta publicación' | t }}</h3>
      <p class="au-hint">{{ 'Se aplican la próxima vez que se reescriba. El texto que ya está escrito no cambia.' | t }}</p>
      <app-post-overrides [overrides]="post().overrides ?? null" [siteId]="siteId()" [channel]="post().channel" [disabled]="!canManage()" [busy]="busy()"
        (save)="saveOverrides($event)" (dirtyChange)="dirty.emit($event)" />
    </section>
    @if (canManage() && rewritable()) {
      <section class="pe__section" aria-labelledby="pe-rewrite">
        <h3 id="pe-rewrite" class="pe__title">{{ 'Reescribir' | t }}</h3>
        <app-post-regenerate [carousel]="post().contentType === 'instagram_carousel'" [busy]="busy()" (regenerate)="rewrite($event)" />
      </section>
    }
    <section class="pe__section" aria-labelledby="pe-versions">
      <h3 id="pe-versions" class="pe__title">{{ 'Versiones anteriores' | t }}</h3>
      <app-post-versions [revisions]="revisions()?.items ?? []" [failed]="revisions() === null" [canRestore]="canManage() && rewritable()" [busy]="busy()"
        (restore)="restore($event)" />
    </section>
  `,
  styles: [`
    :host { display: grid; gap: 28px; min-width: 0; }
    .pe__section { display: grid; gap: 10px; padding-top: 20px; border-top: 1px solid var(--au-border); }
    .pe__title { margin: 0; font-size: var(--au-fs-body); font-weight: 500; }
  `],
})
export class PostEngineComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly toast = inject(ToastService);

  readonly post = input.required<EnginePost>();
  readonly siteId = input.required<string>();
  /** Needs projects.manage. */
  readonly canManage = input(false);
  /** Drafts and failed posts can be rewritten or restored. */
  readonly rewritable = input(false);
  /** The post changed on the server: the page should read it again. */
  readonly changed = output<void>();
  /** True while the choices form holds unsaved edits. */
  readonly dirty = output<boolean>();
  readonly busy = signal(false);

  /** Reads again when the post, its delivery or a restore changes it. */
  private readonly key = computed(() => `${this.post().id}|${this.post().updatedAt}|${this.post().publication?.status ?? ''}`);
  private readonly key$ = toObservable(this.key);
  readonly blockers = toSignal(this.key$.pipe(
    switchMap(() => (this.post().publication?.status === 'published' ? of([]) : load(this.api.getPostBlockers(this.post().id).pipe(map(({ blockers }) => blockers))))),
  ), { initialValue: null as SocialBlocker[] | null });
  readonly decisions = toSignal(this.key$.pipe(
    switchMap(() => load(this.api.getDecisions(this.post().id).pipe(map(({ items }) => items)))),
  ), { initialValue: [] as SocialDecision[] | null });
  readonly revisions = toSignal(this.key$.pipe(
    switchMap(() => load(this.api.getRevisions(this.post().id))),
  ), { initialValue: { current: 0, items: [] } as SocialRevisions | null });
  saveOverrides(draft: Parameters<typeof mergeOverrides>[1]): void {
    this.run(this.api.setPostOverrides(this.post().id, mergeOverrides(this.post().overrides ?? {}, draft)), 'Ajustes guardados.');
  }

  restore(revision: number): void {
    this.run(this.api.restoreRevision(this.post().id, revision), 'Versión restaurada.');
  }

  rewrite(input: RegenerateInput): void {
    this.run(this.api.regenerate(this.post().id, input), 'Reescritura en cola.');
  }

  private run(request: Observable<unknown>, done: string): void {
    if (this.busy()) return;
    this.busy.set(true);
    request.subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.success(done);
        this.changed.emit();
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.error(socialErrorMessage(err, 'No se pudo guardar el cambio.'));
      },
    });
  }
}
