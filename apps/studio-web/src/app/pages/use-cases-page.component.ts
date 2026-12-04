import { CommonModule } from '@angular/common';
import { Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  BRAND_NAME,
  type MarketingLocale,
  getAlternatePagePaths,
  getAssetBySlug,
  getLocalizedPageSeo,
  getLocalizedUseCases,
  getMarketingPath,
} from '../content/marketing-content';
import { SeoService } from '../services/seo.service';

@Component({
  selector: 'app-use-cases-page',
  standalone: true,
  imports: [CommonModule, RouterLink],
  template: `
    <section class="page-hero">
      <p class="marketing-kicker">{{ locale === 'en' ? 'Use cases' : 'Casos de uso' }}</p>
      <h1>
        {{
          locale === 'en'
            ? 'Who uses Auctorio for editorial work'
            : 'Quién usa Auctorio para su trabajo editorial'
        }}
      </h1>
      <p class="marketing-lead">
        {{
          locale === 'en'
            ? 'Newsrooms, agencies and groups with several sites use Auctorio to plan from search demand, review with editors and publish everywhere from one workflow.'
            : 'Redacciones, agencias y grupos con varias webs usan Auctorio para planificar según la búsqueda, revisar con sus editores y publicar en todas partes desde un solo flujo.'
        }}
      </p>
    </section>

    <section class="marketing-section">
      <div class="h-chapters">
        @for (useCase of useCases; track useCase.path; let i = $index) {
          <article class="h-chapter">
            <span class="h-num">0{{ i + 1 }}</span>
            <div class="h-chapter__main">
              <p class="marketing-kicker">{{ useCase.localizedAudience }}</p>
              <h2><a [routerLink]="useCase.path">{{ useCase.localizedName }}</a></h2>
              <p class="h-chapter__summary">{{ useCase.localizedSummary }}</p>
              <a class="h-more" [routerLink]="useCase.path">{{ locale === 'en' ? 'See full use case' : 'Ver caso completo' }}<svg class="h-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5l7 7-7 7" /></svg></a>
            </div>
            <div class="h-chapter__side">
              <p class="h-label">{{ locale === 'en' ? 'Outcomes' : 'Resultados' }}</p>
              <ul class="h-ticks">
                @for (item of useCase.localizedOutcomes; track item) {
                  <li>{{ item }}</li>
                }
              </ul>
            </div>
          </article>
        }
      </div>
    </section>
  `,
})
export class UseCasesPageComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly seo = inject(SeoService);

  readonly locale = (this.route.snapshot.data['locale'] as MarketingLocale | undefined) ?? 'en';
  readonly useCases = getLocalizedUseCases(this.locale);

  constructor() {
    const seoEntry = getLocalizedPageSeo(this.locale, 'use_cases');
    const alternates = getAlternatePagePaths('use_cases');

    this.seo.update({
      title: seoEntry.title,
      description: seoEntry.description,
      path: getMarketingPath(this.locale, 'use_cases'),
      locale: this.locale,
      keywords: seoEntry.keywords,
      alternates: {
        ...alternates,
        'x-default': alternates.en,
      },
      imageAsset: getAssetBySlug('publisher-command-center'),
      schemas: [
        this.seo.createBreadcrumbSchema([
          { name: BRAND_NAME, path: getMarketingPath(this.locale, 'home') },
          {
            name: this.locale === 'en' ? 'Use cases' : 'Casos de uso',
            path: getMarketingPath(this.locale, 'use_cases'),
          },
        ]),
      ],
    });
  }
}
