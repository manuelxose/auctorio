import { TPipe } from '../services/studio-i18n.service';
import { Component } from '@angular/core';
import { SearchConsoleCardComponent } from '../components/seo/search-console-card.component';
import { SeoPerformanceComponent } from '../components/seo/seo-performance.component';

/** Home → Search Console: Google search results first, the connection below. */
@Component({
  selector: 'app-search-console-page',
  standalone: true,
  imports: [TPipe, SearchConsoleCardComponent, SeoPerformanceComponent],
  styles: [`
    .sc { display: grid; gap: 20px; }
    .sc header h1 { margin: 2px 0 4px; }
    .sc-kicker, .sc-muted { margin: 0; color: var(--au-muted); }
    .sc-kicker { font-size: 13px; }
  `],
  template: `
    <section class="au-page sc">
      <header>
        <p class="sc-kicker">{{ 'Centro de operaciones' | t }}</p>
        <h1>{{ 'Search Console' | t }}</h1>
        <p class="sc-muted">{{ 'Clics, impresiones, CTR y posición en Google, con las consultas y páginas que los traen.' | t }}</p>
      </header>
      <app-seo-performance />
      <app-search-console-card />
    </section>
  `,
})
export class SearchConsolePageComponent {}
