import { TPipe } from '../services/studio-i18n.service';
import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, DestroyRef, HostListener, OnInit, computed, inject, linkedSignal, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { Observable, Subscription } from 'rxjs';
import { SocialCarouselComponent, type SocialSlide } from '../components/social-carousel.component';
import { AppIconComponent } from '../components/ui/app-icon.component';
import { SOCIAL_SECTIONS, SOCIAL_VIEWS } from '../layout/studio-nav';
import type { PublishingAccount, SiteSocialMetrics, SiteSocialPost, StudioMediaItem, StudioProjectSummary } from '../models/studio.models';
import { AppContextService } from '../services/app-context.service';
import { StudioApiService } from '../services/studio-api.service';
import { ToastService } from '../services/toast.service';

/** The state a post shows in the queue, from its review and its delivery record. */
export function socialPostState(post: Pick<SiteSocialPost, 'generationStatus' | 'editorialStatus' | 'publication' | 'manualPosts'>): string {
  if (post.generationStatus === 'failed') return 'Error';
  if (post.generationStatus !== 'done') return 'Generando';
  if (post.editorialStatus === 'rejected') return 'Rechazado';
  if (post.editorialStatus === 'draft') return 'Pendiente de aprobación';
  switch (post.publication?.status) {
    case 'scheduled': return 'Programado';
    case 'ready': return 'Listo para publicar a mano';
    case 'published': return 'Publicado';
    case 'canceled': return 'Cancelado';
    case 'unpublished': return 'Retirado';
    case 'failed': return 'Falló la publicación';
    case 'queued':
    case 'publishing': return 'Publicando';
    default: return post.manualPosts ? 'Listo para publicar a mano' : 'Aprobado · conecta una cuenta para programarlo';
  }
}

/** Badge tone for a queue state. */
export function socialStateTone(state: string): 'success' | 'warning' | 'danger' | 'brand' | 'neutral' {
  if (state === 'Publicado') return 'success';
  if (state === 'Programado' || state === 'Publicando') return 'brand';
  if (state === 'Error' || state === 'Falló la publicación' || state.startsWith('Aprobado ·')) return 'danger';
  if (state === 'Pendiente de aprobación' || state === 'Listo para publicar a mano') return 'warning';
  return 'neutral';
}

const FILTERS = [
  { id: 'all', label: 'Todas' },
  { id: 'review', label: 'Por aprobar' },
  { id: 'scheduled', label: 'Programadas' },
  { id: 'published', label: 'Publicadas' },
] as const;
type Filter = typeof FILTERS[number]['id'];
type View = 'posts' | typeof SOCIAL_VIEWS[number]['id'];
type Dialog = 'rename' | 'delete' | 'regenerate' | 'unpublish' | 'media';
type TemplateFormat = 'instagram_carousel' | 'instagram_story' | 'x_post' | 'x_thread';
type SlideDraft = { headline: string; body: string };

export function editSocialHashtags(body: string, tags: string[], tag: string, remove: boolean) {
  const normalize = (value: string) => value.toLowerCase();
  const current = normalize(tag);
  const inCaption = (body.match(/#[\p{L}\p{N}_]+/gu) ?? []).some((item) => normalize(item) === current);
  return remove
    ? {
        hashtags: tags.filter((item) => normalize(item) !== current),
        body: body.replace(/#[\p{L}\p{N}_]+/gu, (item) => normalize(item) === current ? '' : item).trimEnd(),
      }
    : {
        hashtags: [...new Set([...tags.filter((item) => normalize(item) !== current), tag])],
        body: inCaption ? body : [body.trimEnd(), tag].filter(Boolean).join('\n'),
      };
}

/** Thread posts are separated by a blank line in the stored body. */
export function threadParts(body: string): string[] {
  return body.split(/\r?\n\s*\r?\n/).filter((part) => part.trim());
}

function matchesFilter(post: SiteSocialPost, filter: Filter): boolean {
  switch (filter) {
    case 'all': return true;
    case 'review': return post.editorialStatus === 'draft' && post.generationStatus === 'done';
    case 'scheduled': return ['scheduled', 'queued', 'publishing'].includes(post.publication?.status ?? '');
    case 'published': return post.publication?.status === 'published';
  }
}

const FORMAT_LABELS: Record<SiteSocialPost['contentType'], string> = {
  x_post: 'Post', x_thread: 'Hilo', instagram_caption: 'Post', instagram_carousel: 'Carrusel',
  instagram_story: 'Historia', facebook_post: 'Post', social_post: 'Post',
};

const METRIC_FIGURES = [
  { id: 'impressions', label: 'Impresiones' },
  { id: 'reach', label: 'Alcance' },
  { id: 'likes', label: 'Me gusta' },
  { id: 'comments', label: 'Comentarios' },
  { id: 'shares', label: 'Compartidos' },
  { id: 'saves', label: 'Guardados' },
  { id: 'clicks', label: 'Clics' },
] as const;

@Component({
  selector: 'app-social-page',
  standalone: true,
  imports: [TPipe, DatePipe, DecimalPipe, FormsModule, RouterLink, SocialCarouselComponent, AppIconComponent],
  templateUrl: './social-page.component.html',
  styleUrls: ['./social-page.component.css', './social-page-panels.css'],
})
export class SocialPageComponent implements OnInit {
  private readonly api = inject(StudioApiService);
  private readonly appContext = inject(AppContextService);
  private readonly toast = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroy = inject(DestroyRef);
  private request?: Subscription;
  private refreshTimer?: ReturnType<typeof setTimeout>;

  readonly filters = FILTERS;
  readonly channels = SOCIAL_SECTIONS;
  readonly formatLabels = FORMAT_LABELS;
  readonly posts = signal<SiteSocialPost[]>([]);
  readonly channel = signal<SiteSocialPost['channel']>('instagram');
  readonly postId = signal<string | null>(null);
  readonly loading = signal(true);
  readonly loadError = signal(false);
  readonly filter = signal<Filter>('all');
  readonly selectedPostId = signal<string | null>(null);
  readonly view = signal<View>('posts');
  readonly menuOpen = signal(false);
  readonly busy = signal(false);
  readonly templateSources = signal<StudioProjectSummary[]>([]);
  readonly loadingTemplates = signal(false);
  readonly templateError = signal(false);
  readonly dialog = signal<Dialog | null>(null);
  readonly accounts = signal<PublishingAccount[]>([]);
  readonly library = signal<StudioMediaItem[]>([]);
  readonly loadingLibrary = signal(false);
  readonly metrics = signal<SiteSocialMetrics | null>(null);
  readonly loadingMetrics = signal(false);
  readonly metricsError = signal(false);
  readonly browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  readonly templates = computed(() => this.channel() === 'instagram'
    ? [
        { format: 'instagram_carousel', label: 'Carrusel informativo', description: 'Una secuencia de imágenes y un texto.' },
        { format: 'instagram_story', label: 'Historia destacada', description: 'Contenido breve para Stories.' },
      ] as const
    : [
        { format: 'x_post', label: 'Post de X', description: 'Un texto breve a partir del artículo.' },
        { format: 'x_thread', label: 'Hilo de X', description: 'Desarrolla el artículo en cinco posts.' },
      ] as const);
  readonly channelLabel = computed(() => this.channels.find(({ id }) => id === this.channel())?.label ?? '');
  readonly visiblePosts = computed(() => this.posts()
    .filter((post) => matchesFilter(post, this.view() === 'drafts' ? 'review' : this.filter())));
  readonly selected = computed(() => this.visiblePosts().find(({ id }) => id === this.selectedPostId()) ?? this.visiblePosts()[0]);
  readonly caption = linkedSignal(() => this.selected()?.body ?? '');
  readonly parts = linkedSignal(() => threadParts(this.selected()?.body ?? ''));
  readonly slideDrafts = linkedSignal<SlideDraft[]>(() => {
    const post = this.selected();
    return post?.contentType === 'instagram_carousel'
      ? this.slides(post).slice(0, -1).map(({ headline, body }) => ({ headline: headline ?? '', body: body ?? '' }))
      : [];
  });
  readonly slidesDirty = computed(() => {
    const post = this.selected();
    if (!post) return false;
    const saved = this.slides(post).slice(0, -1).map(({ headline, body }) => ({ headline: headline ?? '', body: body ?? '' }));
    return JSON.stringify(saved) !== JSON.stringify(this.slideDrafts());
  });
  readonly channelAccounts = computed(() => {
    const siteId = this.appContext.activeSite()?.id;
    return this.accounts().filter((account) => account.platform === this.channel() && account.enabled && (!account.site || account.site.id === siteId));
  });
  readonly accountId = linkedSignal(() => this.selected()?.publication?.accountId ?? this.channelAccounts()[0]?.id ?? '');
  readonly scheduleTime = linkedSignal(() => {
    const at = this.selected()?.publication?.scheduledFor;
    if (!at) return '';
    const local = new Date(at);
    return new Date(local.getTime() - local.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  readonly counts = computed(() => {
    const posts = this.posts();
    return {
      all: posts.length,
      review: posts.filter((post) => matchesFilter(post, 'review')).length,
      scheduled: posts.filter((post) => matchesFilter(post, 'scheduled')).length,
      published: posts.filter((post) => matchesFilter(post, 'published')).length,
    };
  });
  /** X does not publish reach or clicks; Instagram does not report clicks per post. */
  readonly metricFigures = computed(() => METRIC_FIGURES.filter(({ id }) => id !== 'clicks' && (this.channel() !== 'x' || id !== 'reach')));
  readonly metricsHours = computed(() => Math.round((this.metrics()?.intervalMs ?? 6 * 3_600_000) / 3_600_000));
  readonly hasSimulated = computed(() => this.metrics()?.posts.some(({ simulated }) => simulated) ?? false);
  readonly engagementRate = computed(() => {
    const totals = this.metrics()?.totals;
    if (!totals?.impressions) return null;
    return (totals.likes + totals.comments + totals.shares + totals.saves) / totals.impressions;
  });
  readonly state = socialPostState;
  readonly tone = socialStateTone;

  ngOnInit(): void {
    this.destroy.onDestroy(() => clearTimeout(this.refreshTimer));
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroy)).subscribe((params) => {
      const channel = this.channels.find(({ id }) => id === params.get('tab'))?.id ?? 'instagram';
      const postId = params.get('post');
      const view = SOCIAL_VIEWS.find(({ id }) => id === params.get('view'))?.id ?? 'posts';
      const reload = !this.request || this.channel() !== channel || this.postId() !== postId;
      this.channel.set(channel);
      this.postId.set(postId);
      this.view.set(view);
      this.filter.set('all');
      if (view === 'templates') this.loadTemplateSources();
      if (view === 'stats') this.loadMetrics();
      if (reload) {
        this.selectedPostId.set(null);
        this.posts.set([]);
        this.loadPosts();
        this.loadAccounts();
      }
    });
  }

  slides(post: SiteSocialPost): SocialSlide[] {
    const slides = (post.metadata as { slides?: SocialSlide[] } | null)?.slides;
    return Array.isArray(slides) ? slides : [];
  }

  /** The single image a non-carousel post goes out with: a library pick, else the article cover. */
  imageUrl(post: SiteSocialPost): string | undefined {
    const metadata = post.metadata as { customImageUrl?: string; imageUrl?: string } | null;
    return metadata?.customImageUrl ?? metadata?.imageUrl ?? post.coverUrl ?? undefined;
  }

  hasCustomImage(post: SiteSocialPost): boolean {
    return Boolean((post.metadata as { imageAssetId?: string } | null)?.imageAssetId);
  }

  formatLabel(contentType: string): string {
    return FORMAT_LABELS[contentType as SiteSocialPost['contentType']] ?? 'Post';
  }

  /** Who the preview shows as author: the delivery account, the chosen one, else the site. */
  accountLabel(post: SiteSocialPost): string {
    return post.publication?.account?.displayName
      ?? this.channelAccounts().find(({ id }) => id === this.accountId())?.displayName
      ?? this.appContext.activeSite()?.name
      ?? this.channelLabel();
  }

  isThread(post: SiteSocialPost): boolean {
    return post.contentType === 'x_thread';
  }

  /** The text that would be saved or approved right now. */
  draftBody(post: SiteSocialPost): string {
    return this.isThread(post) ? this.parts().map((part) => part.trim()).filter(Boolean).join('\n\n') : this.caption();
  }

  @HostListener('document:keydown.escape')
  closeMenus(): void {
    this.menuOpen.set(false);
  }

  @HostListener('document:click', ['$event'])
  closeMenuOnOutsideClick(event: MouseEvent): void {
    if (this.menuOpen() && !(event.target instanceof Element && event.target.closest('.more-wrapper'))) {
      this.menuOpen.set(false);
    }
  }

  showPosts(filter: Filter = 'all'): void {
    this.menuOpen.set(false);
    if (this.view() === 'posts') {
      this.filter.set(filter);
      return;
    }
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: this.channel() } })
      .then((navigated) => { if (navigated) this.filter.set(filter); });
  }

  select(post: SiteSocialPost): void {
    if (this.view() !== 'drafts' && this.view() !== 'posts') this.showPosts();
    this.menuOpen.set(false);
    this.selectedPostId.set(post.id);
  }

  isDraft(post: SiteSocialPost): boolean {
    return post.editorialStatus === 'draft' && post.generationStatus === 'done';
  }

  canEditMedia(post: SiteSocialPost): boolean {
    return this.isDraft(post) && !post.publication;
  }

  canDelete(post: SiteSocialPost): boolean {
    return !post.publication && post.threadPosition === null
      && (post.editorialStatus === 'draft' || post.editorialStatus === 'rejected')
      && (post.generationStatus === 'done' || post.generationStatus === 'failed');
  }

  canSchedule(post: SiteSocialPost): boolean {
    return post.editorialStatus === 'approved' && (!post.publication
      || ['draft', 'ready', 'scheduled', 'failed', 'canceled'].includes(post.publication.status));
  }

  approve(post: SiteSocialPost, body = post.body): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.api.updateSocial(post.id, { body, editorialStatus: 'approved' }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (res) => {
        this.busy.set(false);
        if ((res as { needsAccount?: boolean }).needsAccount) this.toast.error('Aprobado, pero sin cuenta conectada no se programa. Elige o conecta una cuenta en Publicación.');
        else this.toast.success('Post aprobado.');
        this.loadPosts();
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.error(err?.error?.message ?? 'No se pudo aprobar el post.');
      },
    });
  }

  reject(post: SiteSocialPost): void {
    this.menuOpen.set(false);
    this.save(this.api.updateSocial(post.id, { editorialStatus: 'rejected' }), 'Publicación rechazada.');
  }

  saveCaption(post: SiteSocialPost): void {
    this.save(this.api.updateSocial(post.id, { body: this.draftBody(post) }), 'Texto guardado.');
  }

  setPart(index: number, value: string): void {
    this.parts.update((parts) => parts.map((part, at) => at === index ? value : part));
  }

  addPart(): void {
    this.parts.update((parts) => [...parts, '']);
  }

  removePart(index: number): void {
    this.parts.update((parts) => parts.filter((_, at) => at !== index));
  }

  changeHashtag(post: SiteSocialPost, value: string, remove = false): void {
    const tag = '#' + value.trim().replace(/^#/, '');
    if (!/^#[\p{L}\p{N}_]+$/u.test(tag)) {
      this.toast.error('Usa letras, números o guiones bajos en el hashtag.');
      return;
    }
    const changes = editSocialHashtags(this.draftBody(post), post.hashtags ?? [], tag, remove);
    this.save(this.api.updateSocial(post.id, changes), remove ? 'Hashtag eliminado.' : 'Hashtag guardado.');
  }

  setSlide(index: number, field: keyof SlideDraft, value: string): void {
    this.slideDrafts.update((slides) => slides.map((slide, at) => at === index ? { ...slide, [field]: value } : slide));
  }

  moveSlide(index: number, offset: -1 | 1): void {
    this.slideDrafts.update((slides) => {
      const next = [...slides];
      [next[index], next[index + offset]] = [next[index + offset], next[index]];
      return next;
    });
  }

  removeSlide(index: number): void {
    this.slideDrafts.update((slides) => slides.filter((_, at) => at !== index));
  }

  addSlide(): void {
    this.slideDrafts.update((slides) => [...slides, { headline: '', body: '' }]);
  }

  saveSlides(post: SiteSocialPost): void {
    const slides = this.slideDrafts().map(({ headline, body }) => ({ headline: headline.trim(), body: body.trim() }));
    if (!slides.length || slides.some(({ headline }) => !headline)) {
      this.toast.error('Cada diapositiva necesita un título.');
      return;
    }
    this.save(this.api.updateSocialMedia(post.id, { slides }), 'Diapositivas guardadas.');
  }

  chooseImage(post: SiteSocialPost, element: HTMLDialogElement, imageAssetId: string | null): void {
    this.save(this.api.updateSocialMedia(post.id, { imageAssetId }), imageAssetId ? 'Imagen cambiada.' : 'Vuelve a usar la portada del artículo.', () => element.close());
  }

  duplicate(post: SiteSocialPost): void {
    this.menuOpen.set(false);
    this.save(this.api.duplicateSocial(post.id), 'Copia guardada como borrador.', (copy) => {
      if (this.postId()) {
        void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: post.channel, post: copy.id } });
        return;
      }
      this.filter.set('all');
      this.select({ ...post, id: copy.id });
    });
  }

  showDialog(dialog: Dialog, element: HTMLDialogElement): void {
    this.menuOpen.set(false);
    this.dialog.set(dialog);
    if (dialog === 'media') this.loadLibrary();
    element.showModal();
  }

  submitDialog(element: HTMLDialogElement, post: SiteSocialPost, text: string): void {
    const done = () => element.close();
    switch (this.dialog()) {
      case 'rename':
        if (!text.trim()) return;
        this.save(this.api.updateSocial(post.id, { title: text.trim() }), 'Título actualizado.', done);
        break;
      case 'regenerate':
        this.save(this.api.regenerateSocial(post.id, text.trim() || undefined), 'Generación en cola.', done);
        break;
      case 'unpublish':
        if (post.publication) this.save(this.api.unpublishPublication(post.publication.id), 'Retirada en cola.', done);
        break;
      case 'delete':
        this.save(this.api.deleteSocialDraft(post.id), 'Borrador eliminado.', () => {
          done();
          if (this.postId()) void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: post.channel } });
        });
        break;
    }
  }

  schedule(post: SiteSocialPost): void {
    const date = new Date(this.scheduleTime());
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
      this.toast.error('Elige una fecha y hora futuras.');
      return;
    }
    this.save(this.api.scheduleSocial(post.id, date.toISOString(), this.accountId() || undefined), 'Publicación programada.');
  }

  /** X's own composer with the text already written: free, no API. */
  xComposeUrl(text: string): string {
    return `https://x.com/intent/post?text=${encodeURIComponent(text)}`;
  }

  async copyText(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.toast.success('Texto copiado.');
    } catch {
      this.toast.error('Selecciona el texto y cópialo.');
    }
  }

  markPublished(post: SiteSocialPost): void {
    this.save(this.api.markSocialPublished(post.id), 'Marcada como publicada.');
  }

  publishNow(id: string): void {
    this.save(this.api.publishNow(id), 'Publicación enviada a la cola.');
  }

  cancelSchedule(id: string): void {
    this.save(this.api.cancelPublication(id), 'Programación cancelada.');
  }

  retry(id: string): void {
    this.save(this.api.retryPublication(id), 'Reintento en cola.');
  }

  createFromTemplate(format: TemplateFormat, projectId: string): void {
    if (!this.templateSources().some(({ id }) => id === projectId)) return;
    this.save(this.api.generateSocial(projectId, {
      channels: [this.channel()],
      ...(format === 'x_thread' ? { threadLength: 5 } : {}),
      ...(format === 'instagram_carousel' || format === 'instagram_story' ? { instagramFormat: format } : {}),
    }), 'Generación en cola.', () => this.showPosts());
  }

  loadTemplateSources(): void {
    const siteId = this.appContext.activeSite()?.id;
    if (!siteId || this.loadingTemplates()) return;
    this.loadingTemplates.set(true);
    this.templateError.set(false);
    this.templateSources.set([]);
    this.api.listProjects({ siteId, pageSize: 100 }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: ({ items }) => {
        this.templateSources.set(items.filter(({ versionCount }) => versionCount > 0));
        this.loadingTemplates.set(false);
      },
      error: () => {
        this.templateError.set(true);
        this.loadingTemplates.set(false);
      },
    });
  }

  loadAccounts(): void {
    this.api.listPublishingAccounts(this.channel()).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: ({ items }) => this.accounts.set(items),
      error: () => this.accounts.set([]),
    });
  }

  loadLibrary(): void {
    const siteId = this.appContext.activeSite()?.id;
    if (!siteId || this.loadingLibrary()) return;
    this.loadingLibrary.set(true);
    this.api.listMedia(1, 48, { siteId }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: ({ items }) => {
        this.library.set(items.filter((item) => item.assetUrl));
        this.loadingLibrary.set(false);
      },
      error: () => {
        this.library.set([]);
        this.loadingLibrary.set(false);
      },
    });
  }

  loadMetrics(): void {
    const siteId = this.appContext.activeSite()?.id;
    if (!siteId) return;
    this.loadingMetrics.set(true);
    this.metricsError.set(false);
    this.api.getSocialMetrics(siteId, this.channel()).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (report) => {
        this.metrics.set(report);
        this.loadingMetrics.set(false);
      },
      error: () => {
        this.metricsError.set(true);
        this.loadingMetrics.set(false);
      },
    });
  }

  syncMetrics(): void {
    const siteId = this.appContext.activeSite()?.id;
    if (!siteId) return;
    this.save(this.api.syncSocialMetrics(siteId), 'Métricas leídas de la red.', ({ failed }) => {
      if (failed) this.toast.error(`No se pudieron leer ${failed} publicaciones. Revisa el motivo en la tabla.`);
      this.loadMetrics();
    });
  }

  private save<T>(request: Observable<T>, message: string, after?: (value: T) => void): void {
    if (this.busy()) return;
    const channel = this.channel();
    const postId = this.postId();
    this.busy.set(true);
    request.pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (value) => {
        this.busy.set(false);
        this.toast.success(message);
        if (channel === this.channel() && postId === this.postId()) {
          after?.(value);
          this.loadPosts();
        }
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.error(err?.error?.message ?? 'No se pudo guardar el cambio.');
      },
    });
  }

  loadPosts(background = false): void {
    clearTimeout(this.refreshTimer);
    this.request?.unsubscribe();
    this.loadError.set(false);
    const siteId = this.appContext.activeSite()?.id;
    if (!siteId) {
      this.loading.set(false);
      return;
    }
    if (!background) this.loading.set(true);
    this.request = this.api.listSiteSocial(siteId, this.channel(), this.postId()).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: ({ items }) => {
        if (background) {
          const previous = new Map(this.posts().map((post) => [post.id, post]));
          this.posts.set(items.map((post) => {
            const saved = previous.get(post.id);
            return saved?.updatedAt === post.updatedAt && saved?.publication?.status === post.publication?.status ? saved : post;
          }));
        } else {
          this.posts.set(items);
        }
        this.loading.set(false);
        if (items.some((post) => ['queued', 'processing'].includes(post.generationStatus)
          || ['queued', 'publishing'].includes(post.publication?.status ?? ''))) {
          this.refreshTimer = setTimeout(() => this.loadPosts(true), 5000);
        }
      },
      error: () => {
        if (background) this.refreshTimer = setTimeout(() => this.loadPosts(true), 10000);
        else this.loadError.set(true);
        this.loading.set(false);
      },
    });
  }
}
