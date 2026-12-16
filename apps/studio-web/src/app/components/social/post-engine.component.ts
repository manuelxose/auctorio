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
import { INTENT_LABELS, OBJECTIVE_LABELS } from './social-labels';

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
      <section class="pe__blockers" aria-labelledby="pe-blockers">
        <h3 id="pe-blockers" class="pe__title">{{ 'Qué la frena' | t }}</h3>
        <app-blocker-list [blockers]="blockers() ?? []" />
      </section>
    }
    <div class="pe__details">
      @if (post().dimensions || decisions()?.length || decisions() === null) {
        <details>
          <summary><strong>{{ 'Por qué esta publicación' | t }}</strong><span class="au-muted">{{ whySummary() | t }}</span></summary>
          <app-post-why [dimensions]="post().dimensions ?? null" [decisions]="decisions() ?? []" [failed]="decisions() === null" />
        </details>
      }
      <details>
        <summary><strong>{{ 'Ajustes de esta publicación' | t }}</strong><span class="au-muted">{{ choicesSummary() | t }}</span></summary>
        <p class="au-hint">{{ 'Se aplican la próxima vez que se reescriba. El texto que ya está escrito no cambia.' | t }}</p>
        <app-post-overrides [overrides]="post().overrides ?? null" [siteId]="siteId()" [channel]="post().channel" [disabled]="!canManage()" [busy]="busy()"
          (save)="saveOverrides($event)" (dirtyChange)="dirty.emit($event)" />
      </details>
      @if (canManage() && rewritable()) {
        <details>
          <summary><strong>{{ 'Reescribir' | t }}</strong><span class="au-muted">{{ 'Con IA, solo lo que elijas' | t }}</span></summary>
          <app-post-regenerate [carousel]="post().contentType === 'instagram_carousel'" [busy]="busy()" (regenerate)="rewrite($event)" />
        </details>
      }
      @if (revisions() === null || revisions()?.items?.length) {
        <details>
          <summary><strong>{{ 'Versiones anteriores' | t }}</strong><span class="au-muted">{{ revisions() === null ? ('No se pudieron cargar.' | t) : ('{n} guardadas' | t: { n: revisions()?.items?.length }) }}</span></summary>
          <app-post-versions [revisions]="revisions()?.items ?? []" [failed]="revisions() === null" [canRestore]="canManage() && rewritable()" [busy]="busy()"
            (restore)="restore($event)" />
        </details>
      }
    </div>
  `,
  styles: [`
    /* The host adds no box: the blockers sit under the header and the details under the body of the page grid. */
    :host { display: contents; }
    .pe__blockers { order: 1; padding-top: 16px; }
    .pe__details { order: 3; display: grid; margin-top: 28px; border-top: 1px solid var(--au-border); }
    .pe__title { margin: 0 0 6px; font-size: var(--au-fs-body); font-weight: 500; }
    details { padding: 12px 0; border-bottom: 1px solid var(--au-border); }
    summary { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 12px; cursor: pointer; font-size: var(--au-fs-body-sm); }
    summary strong { font-weight: 500; font-size: var(--au-fs-body); }
    details[open] > summary { margin-bottom: 12px; }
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
  /** Approval is shown next to the Aprobar button, so it is left out here. */
  readonly blockers = toSignal(this.key$.pipe(
    switchMap(() => (this.post().publication?.status === 'published' ? of([]) : load(this.api.getPostBlockers(this.post().id).pipe(map(({ blockers }) => blockers.filter((item) => item.code !== 'awaiting_approval')))))),
  ), { initialValue: null as SocialBlocker[] | null });
  readonly whySummary = computed(() => {
    const d = this.post().dimensions;
    return d ? [OBJECTIVE_LABELS[d.objective] ?? d.objective, INTENT_LABELS[d.intent] ?? d.intent].join(' · ') : 'Cómo se escribió';
  });
  readonly choicesSummary = computed(() => (Object.values(this.post().overrides ?? {}).some(Boolean) ? 'Con ajustes propios' : 'Como la estrategia'));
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
