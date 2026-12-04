import { CommonModule } from '@angular/common';
import { Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  BRAND_NAME,
  type MarketingLocale,
  getAlternatePagePaths,
  getLocalizedExamples,
  getLocalizedPageSeo,
  getMarketingPath,
} from '../content/marketing-content';
import { SeoService } from '../services/seo.service';

@Component({
  selector: 'app-examples-page',
  standalone: true,
  imports: [CommonModule, RouterLink],
  template: `
    <section class="page-hero">
      <p class="marketing-kicker">{{ locale === 'en' ? 'Workflows' : 'Flujos de trabajo' }}</p>
      <h1>
        {{
          locale === 'en'
            ? 'Editorial workflow examples, step by step'
            : 'Ejemplos de flujo editorial, paso a paso'
        }}
      </h1>
      <p class="marketing-lead">
        {{
          locale === 'en'
            ? 'Four situations every editorial team knows: choosing what to cover, reviewing before publishing, sending one piece everywhere and planning the week.'
            : 'Cuatro situaciones que conoce cualquier redacción: decidir qué cubrir, revisar antes de publicar, enviar una pieza a todas partes y planificar la semana.'
        }}
      </p>
    </section>

    <section class="marketing-section">
      <div class="h-showcase">
        @for (example of examples; track example.localizedTitle; let i = $index) {
          <article class="h-show">
            @if (example.asset) {
              <figure>
                <img
                  [src]="example.asset.compactPath"
                  [srcset]="example.asset.compactPath + ' 960w, ' + example.asset.defaultPath + ' 1600w'"
                  sizes="(max-width: 900px) 100vw, 680px"
                  [alt]="example.asset.alt[locale]"
                  [width]="example.asset.width"
                  [height]="example.asset.height"
                  loading="lazy"
                  decoding="async"
                />
              </figure>
            }
            <div class="h-show__copy">
              <p class="marketing-kicker"><span class="h-num">0{{ i + 1 }}</span> {{ example.localizedEyebrow }}</p>
              <h2>{{ example.localizedTitle }}</h2>
              <p>{{ example.localizedSummary }}</p>
              <ul class="h-ticks">
                @for (bullet of example.localizedBullets; track bullet) {
                  <li>{{ bullet }}</li>
                }
              </ul>
            </div>
          </article>
        }
      </div>
    </section>

    <section class="marketing-section h-final">
      <p class="marketing-kicker">{{ locale === 'en' ? 'Early access' : 'Acceso anticipado' }}</p>
      <h2>{{ locale === 'en' ? 'Want to see these workflows with your own sites?' : '¿Quieres ver estos flujos con tus propias webs?' }}</h2>
      <div class="hero-actions">
        <a class="marketing-button h-final__primary" [routerLink]="getMarketingPath(locale, 'contact')">{{ locale === 'en' ? 'Join the waitlist' : 'Únete a la lista de espera' }}</a>
      </div>
    </section>
  `,
})
export class ExamplesPageComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly seo = inject(SeoService);

  readonly locale = (this.route.snapshot.data['locale'] as MarketingLocale | undefined) ?? 'en';
  readonly examples = getLocalizedExamples(this.locale);

  constructor() {
    const seoEntry = getLocalizedPageSeo(this.locale, 'examples');
    const alternates = getAlternatePagePaths('examples');

    this.seo.update({
      title: seoEntry.title,
      description: seoEntry.description,
      path: getMarketingPath(this.locale, 'examples'),
      locale: this.locale,
      keywords: seoEntry.keywords,
      alternates: {
        ...alternates,
        'x-default': alternates.en,
      },
      imageAsset: this.examples[0]?.asset ?? null,
      schemas: [
        this.seo.createBreadcrumbSchema([
          { name: BRAND_NAME, path: getMarketingPath(this.locale, 'home') },
          {
            name: this.locale === 'en' ? 'Examples' : 'Ejemplos',
            path: getMarketingPath(this.locale, 'examples'),
          },
        ]),
      ],
    });
  }

  protected readonly getMarketingPath = getMarketingPath;
}
