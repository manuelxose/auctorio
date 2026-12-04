import { CommonModule } from '@angular/common';
import { Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  BRAND_NAME,
  type MarketingLocale,
  getAlternatePagePaths,
  getAssetBySlug,
  getHomeExamples,
  getLocalizedFaqEntries,
  getLocalizedPageSeo,
  getLocalizedUseCases,
  getMarketingHomeContent,
  getMarketingPath,
  getStudioLoginPath,
} from '../content/marketing-content';
import { SeoService } from '../services/seo.service';
import { AppIconComponent } from '../components/ui/app-icon.component';

type StagePara = { h?: string; p: string; mark?: string; after?: string };
const HERO_STAGE: Record<MarketingLocale, {
  label: string; crumb: string; request: string; approve: string; type: string; title: string;
  paras: StagePara[]; checksTitle: string; checks: [string, string][]; approved: string;
  destTitle: string; dests: [string, string][]; queued: string; published: string;
}> = {
  en: {
    label: 'Auctorio review screen: a draft passes its pre-publication checks, an editor approves it and it goes out to five destinations',
    crumb: 'Review queue · Northline Times',
    request: 'Request changes',
    approve: 'Approve',
    type: 'Explainer · 1,240 words',
    title: 'Budget 2027: what changes for households',
    paras: [
      { p: 'The government presented its 2027 budget on Tuesday. Income tax bands rise with inflation for the first time since 2022.' },
      { h: 'Income tax', p: 'The personal allowance moves to €16,400. ', mark: 'A household on the median wage keeps about €210 more a year', after: ', according to the ministry tables.' },
      { h: 'Energy bills', p: 'The monthly support of €40 per household stops on 31 March.' },
    ],
    checksTitle: 'Pre-publication checks',
    checks: [['SEO title', '40 characters'], ['Meta description', '148 characters'], ['Structured data', 'NewsArticle'], ['Image alt text', '3 of 3 images'], ['Sources', '4 linked']],
    approved: 'Approved by Elena Ruiz',
    destTitle: 'One approval, five destinations',
    dests: [['northlinetimes.com', 'Full article'], ['Northline Money', 'Shorter cut'], ['X', 'Thread'], ['Instagram', 'Carousel'], ['Partner feed', 'Summary']],
    queued: 'Queued',
    published: 'Published',
  },
  es: {
    label: 'Pantalla de revisión de Auctorio: un borrador pasa sus comprobaciones, una editora lo aprueba y sale a cinco destinos',
    crumb: 'Cola de revisión · Northline Times',
    request: 'Pedir cambios',
    approve: 'Aprobar',
    type: 'Explicativo · 1.240 palabras',
    title: 'Presupuestos 2027: qué cambia para los hogares',
    paras: [
      { p: 'El Gobierno presentó el martes los presupuestos de 2027. Los tramos del IRPF suben con la inflación por primera vez desde 2022.' },
      { h: 'IRPF', p: 'El mínimo personal pasa a 16.400 €. ', mark: 'Un hogar con el salario mediano conserva unos 210 € más al año', after: ', según las tablas del ministerio.' },
      { h: 'Factura de la luz', p: 'La ayuda mensual de 40 € por hogar termina el 31 de marzo.' },
    ],
    checksTitle: 'Comprobaciones antes de publicar',
    checks: [['Título SEO', '46 caracteres'], ['Meta descripción', '148 caracteres'], ['Datos estructurados', 'NewsArticle'], ['Texto alternativo', '3 de 3 imágenes'], ['Fuentes', '4 enlazadas']],
    approved: 'Aprobado por Elena Ruiz',
    destTitle: 'Una aprobación, cinco destinos',
    dests: [['northlinetimes.com', 'Artículo completo'], ['Northline Money', 'Versión corta'], ['X', 'Hilo'], ['Instagram', 'Carrusel'], ['Feed de partners', 'Resumen']],
    queued: 'En cola',
    published: 'Publicado',
  },
};

@Component({
  selector: 'app-home-page',
  standalone: true,
  imports: [CommonModule, RouterLink, AppIconComponent],
  template: `
    <section class="h-hero">
      <p class="marketing-kicker h-fade">{{ content.kicker }}</p>
      <h1 class="h-title" [attr.aria-label]="content.title">
        @for (word of titleWords; track $index; let i = $index, last = $last) {
          <span class="h-word" [class.h-word--mark]="last" aria-hidden="true"><span [style.--i]="i">{{ word }}</span>@if (last) {<svg class="h-mark" viewBox="0 0 300 18" preserveAspectRatio="none" aria-hidden="true"><path d="M3 12 C 70 4, 150 3, 297 9" /></svg>}</span>{{ last ? '' : ' ' }}
        }
      </h1>

      <div class="h-hero__row h-fade" style="--d: 420ms">
        <div>
          <p class="h-lead">{{ content.lead }}</p>
          <div class="hero-actions">
            <a class="marketing-button marketing-button--primary" [routerLink]="getPagePath('contact')">{{ content.primaryCta }}</a>
            <a class="marketing-button marketing-button--ghost" [routerLink]="getPagePath('examples')">{{ content.secondaryCta }}</a>
          </div>
        </div>
        <ul class="h-ticks">
          @for (highlight of content.highlights; track highlight) {
            <li>{{ highlight }}</li>
          }
        </ul>
      </div>

      <div class="h-stage" role="img" [attr.aria-label]="stage.label">
        <div class="h-stage__bar" aria-hidden="true">
          <span class="h-stage__logo"><img src="/logo.svg" alt="" width="20" height="20" />Auctorio</span>
          <span class="h-stage__crumb">{{ stage.crumb }}</span>
          <span class="h-stage__actions"><span class="h-chip">{{ stage.request }}</span><span class="h-chip h-chip--ink">{{ stage.approve }}</span></span>
        </div>
        <div class="h-stage__body" aria-hidden="true">
          <article class="h-draft">
            <span class="h-tag">{{ stage.type }}</span>
            <h2>{{ stage.title }}</h2>
            @for (para of stage.paras; track $index) {
              @if (para.h) { <h3>{{ para.h }}</h3> }
              <p>{{ para.p }}@if (para.mark) {<mark>{{ para.mark }}</mark>}{{ para.after }}</p>
            }
          </article>
          <div class="h-panel">
            <p class="h-panel__title">{{ stage.checksTitle }}</p>
            <ul class="h-checks">
              @for (check of stage.checks; track check[0]; let i = $index) {
                <li [style.--d]="(700 + i * 380) + 'ms'">
                  <span class="h-tick"><svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7" /></svg></span>
                  <span><b>{{ check[0] }}</b><small>{{ check[1] }}</small></span>
                </li>
              }
            </ul>
            <p class="h-approved" style="--d: 2700ms"><span class="h-avatar">ER</span>{{ stage.approved }}</p>
          </div>
        </div>
        <div class="h-dests" aria-hidden="true">
          <p class="h-dests__title">{{ stage.destTitle }}</p>
          @for (dest of stage.dests; track dest[0]; let i = $index) {
            <div class="h-dest" [style.--d]="(3100 + i * 260) + 'ms'">
              <b>{{ dest[0] }}</b><small>{{ dest[1] }}</small>
              <span class="h-dest__state"><i></i><span class="h-dest__q">{{ stage.queued }}</span><span class="h-dest__p">{{ stage.published }}</span></span>
            </div>
          }
        </div>
      </div>

      <dl class="h-facts">
        @for (metric of content.metrics; track metric.value) {
          <div><dt>{{ metric.value }}</dt><dd>{{ metric.label }}</dd></div>
        }
      </dl>
    </section>

    <section class="marketing-section h-split">
      <div class="h-split__head">
        <p class="marketing-kicker">{{ content.problemEyebrow }}</p>
        <h2 class="h-h2">{{ content.problemTitle }}</h2>
      </div>
      <ol class="h-numbered">
        @for (pain of content.painPoints; track $index; let i = $index) {
          <li><span class="h-num">0{{ i + 1 }}</span><p>{{ pain }}</p></li>
        }
      </ol>
    </section>

    <section class="marketing-section">
      <div class="h-head">
        <p class="marketing-kicker">{{ content.platformEyebrow }}</p>
        <h2 class="h-h2">{{ content.platformTitle }}</h2>
      </div>
      <div class="h-features">
        @for (capability of content.capabilities; track capability.title; let i = $index) {
          <article>
            <app-icon [name]="capabilityIcons[i % capabilityIcons.length]" aria-hidden="true"></app-icon>
            <h3>{{ capability.title }}</h3>
            <p>{{ capability.body }}</p>
          </article>
        }
      </div>
    </section>

    <section class="marketing-section h-band">
      <div class="h-head">
        <p class="marketing-kicker">{{ content.workflowEyebrow }}</p>
        <h2 class="h-h2">{{ content.workflowTitle }}</h2>
      </div>
      <ol class="h-steps">
        @for (step of content.workflowSteps; track step.title; let i = $index) {
          <li [style.--i]="i">
            <span class="h-steps__dot">{{ i + 1 }}</span>
            <h3>{{ step.title }}</h3>
            <p>{{ step.body }}</p>
          </li>
        }
      </ol>
    </section>

    <section class="marketing-section">
      <div class="h-head">
        <p class="marketing-kicker">{{ content.examplesEyebrow }}</p>
        <h2 class="h-h2">{{ content.examplesTitle }}</h2>
      </div>
      <div class="h-showcase">
        @for (example of examples; track example.localizedTitle) {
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
              <p class="marketing-kicker">{{ example.localizedEyebrow }}</p>
              <h3>{{ example.localizedTitle }}</h3>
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

    <section class="marketing-section">
      <div class="h-head">
        <p class="marketing-kicker">{{ content.useCasesEyebrow }}</p>
        <h2 class="h-h2">{{ content.useCasesTitle }}</h2>
      </div>
      <div class="h-rows">
        @for (useCase of useCases; track useCase.path) {
          <a class="h-row" [routerLink]="useCase.path">
            <span class="h-row__name">{{ useCase.localizedName }}</span>
            <span class="h-row__text"><small>{{ useCase.localizedAudience }}</small>{{ useCase.localizedSummary }}</span>
            <span class="h-row__go">{{ locale === 'en' ? 'View use case' : 'Ver caso de uso' }}<app-icon name="arrow-right" aria-hidden="true"></app-icon></span>
          </a>
        }
      </div>
    </section>

    <section class="marketing-section h-split">
      <div class="h-split__head">
        <p class="marketing-kicker">{{ content.faqEyebrow }}</p>
        <h2 class="h-h2">{{ content.faqTitle }}</h2>
      </div>
      <div class="h-faq">
        @for (faq of faqs; track faq.question; let first = $first) {
          <details [attr.open]="first ? '' : null">
            <summary><h3>{{ faq.question }}</h3></summary>
            <p>{{ faq.answer }}</p>
          </details>
        }
      </div>
    </section>

    <section class="marketing-section h-final">
      <p class="marketing-kicker">{{ content.finalEyebrow }}</p>
      <h2>{{ content.finalTitle }}</h2>
      <p class="h-final__lead">{{ content.finalLead }}</p>
      <div class="hero-actions">
        <a class="marketing-button h-final__primary" [routerLink]="getPagePath('contact')">{{ locale === 'en' ? 'Join the waitlist' : 'Únete a la lista de espera' }}</a>
        <a class="h-final__link" [href]="studioLoginPath">{{ locale === 'en' ? 'Enter Studio' : 'Entrar al Studio' }}</a>
      </div>
    </section>
  `,
})
export class HomePageComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly seo = inject(SeoService);

  readonly locale = (this.route.snapshot.data['locale'] as MarketingLocale | undefined) ?? 'en';
  readonly content = getMarketingHomeContent(this.locale);
  readonly brandName = BRAND_NAME;
  readonly studioLoginPath = getStudioLoginPath();
  readonly faqs = getLocalizedFaqEntries(this.locale);
  readonly examples = getHomeExamples(this.locale);
  readonly heroAsset = getAssetBySlug('content-operations-showcase');
  readonly titleWords = this.content.title.split(' ');
  /** Copy for the animated review scene in the hero: one article checked, approved and sent out. */
  readonly stage = HERO_STAGE[this.locale];
  /** Workflow, search, assets, multi-site — same order as content.capabilities. */
  readonly capabilityIcons = ['plan', 'search', 'media', 'globe'];
  readonly useCases = getLocalizedUseCases(this.locale).map((useCase) => {
    const leadAsset = getAssetBySlug(useCase.assetSlugs[0] || '');
    return {
      ...useCase,
      leadAsset: leadAsset
        ? {
            ...leadAsset,
            localizedAlt: leadAsset.alt[this.locale],
          }
        : null,
    };
  });

  constructor() {
    const seoEntry = getLocalizedPageSeo(this.locale, 'home');
    const alternates = getAlternatePagePaths('home');

    this.seo.update({
      title: seoEntry.title,
      description: seoEntry.description,
      path: getMarketingPath(this.locale, 'home'),
      locale: this.locale,
      keywords: seoEntry.keywords,
      alternates: {
        ...alternates,
        'x-default': alternates.en,
      },
      imageAsset: this.heroAsset,
      schemas: [
        this.seo.createBreadcrumbSchema([
          {
            name: this.locale === 'en' ? BRAND_NAME : 'Auctorio',
            path: getMarketingPath(this.locale, 'home'),
          },
        ]),
        this.seo.createFaqSchema(this.faqs),
      ],
    });
  }

  getPagePath(pageKey: 'use_cases' | 'examples' | 'contact'): string {
    return getMarketingPath(this.locale, pageKey);
  }
}
