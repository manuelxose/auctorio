import { CommonModule } from '@angular/common';
import { Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { BLOG_PATH, getArticlePath, getArticles, getArticleWordCount } from '../content/articles';
import { getAssetBySlug, getMarketingPath, type MarketingLocale } from '../content/marketing-content';
import { SeoService } from '../services/seo.service';

@Component({
  selector: 'app-blog-page',
  standalone: true,
  imports: [CommonModule, RouterLink],
  template: `
    <section class="page-hero">
      <p class="marketing-kicker">Blog</p>
      <h1>{{ copy.title }}</h1>
      <p class="marketing-lead">{{ copy.lead }}</p>
    </section>

    <section class="marketing-section">
      @if (articles[0]; as lead) {
        <article class="h-show h-show--lead">
          @if (lead.asset) {
            <figure>
              <img
                [src]="lead.asset.compactPath"
                [srcset]="lead.asset.compactPath + ' 960w, ' + lead.asset.defaultPath + ' 1600w'"
                sizes="(max-width: 900px) 100vw, 680px"
                [alt]="lead.asset.alt[locale]"
                [width]="lead.asset.width"
                [height]="lead.asset.height"
                decoding="async"
              />
            </figure>
          }
          <div class="h-show__copy">
            <p class="marketing-kicker">{{ lead.kicker }} · {{ lead.minutes }} {{ copy.minutes }}</p>
            <h2><a [routerLink]="lead.path">{{ lead.title }}</a></h2>
            <p>{{ lead.description }}</p>
            <a class="h-more" [routerLink]="lead.path">{{ copy.read }}<svg class="h-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5l7 7-7 7" /></svg></a>
          </div>
        </article>
      }

      <div class="h-posts">
        @for (article of articles.slice(1); track article.path) {
          <a class="h-post" [routerLink]="article.path">
            <span class="h-post__meta">{{ article.kicker }} · {{ article.minutes }} {{ copy.minutes }}</span>
            <span class="h-post__title">{{ article.title }}</span>
            <span class="h-post__text">{{ article.description }}</span>
            <svg class="h-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5l7 7-7 7" /></svg>
          </a>
        }
      </div>
    </section>
  `,
})
export class BlogPageComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly seo = inject(SeoService);

  readonly locale = (this.route.snapshot.data['locale'] as MarketingLocale | undefined) ?? 'en';
  readonly copy =
    this.locale === 'es'
      ? { title: 'Guías sobre flujo editorial, SEO y publicación', lead: 'Artículos prácticos para redacciones y equipos de contenido: cómo planificar, revisar y publicar mejor.', minutes: 'min de lectura', read: 'Leer la guía' }
      : { title: 'Guides on editorial workflow, SEO and publishing', lead: 'Practical articles for newsrooms and content teams on planning, reviewing and publishing better.', minutes: 'min read', read: 'Read the guide' };
  readonly articles = getArticles(this.locale).map((article) => ({
    ...article,
    path: getArticlePath(article),
    asset: getAssetBySlug(article.heroAssetSlug),
    minutes: Math.round(getArticleWordCount(article) / 220),
  }));

  constructor() {
    const path = BLOG_PATH[this.locale];
    this.seo.update({
      title: this.locale === 'es' ? 'Blog: flujo editorial, SEO y publicación' : 'Blog: editorial workflow, SEO and publishing',
      description:
        this.locale === 'es'
          ? 'Guías prácticas para redacciones y equipos de contenido sobre flujo de trabajo editorial, SEO para medios, uso de IA y publicación en varias webs.'
          : 'Practical guides for newsrooms and content teams on editorial workflow, SEO for publishers, using AI and publishing to several sites.',
      path,
      locale: this.locale,
      alternates: { en: BLOG_PATH.en, es: BLOG_PATH.es, 'x-default': BLOG_PATH.en },
      schemas: [
        this.seo.createBreadcrumbSchema([
          { name: this.locale === 'es' ? 'Inicio' : 'Home', path: getMarketingPath(this.locale, 'home') },
          { name: 'Blog', path },
        ]),
      ],
    });
  }
}
