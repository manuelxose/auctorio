import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { SOCIAL_TABS } from '../../layout/studio-nav';
import { AppContextService } from '../../services/app-context.service';
import { TPipe } from '../../services/studio-i18n.service';

/** Header and tabs of the social area. Put it first on every page of the area; the page adds its own <h2>. */
@Component({
  selector: 'app-social-nav',
  standalone: true,
  imports: [RouterLink, RouterLinkActive, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="au-page__header">
      <div>
        <h1 class="au-page__title">{{ 'Redes' | t }}</h1>
        <p class="au-page__subtitle">{{ 'Planifica, escribe, publica y mide tus redes sociales.' | t }}</p>
      </div>
    </header>
    <nav class="au-tabs" [attr.aria-label]="'Secciones de Redes' | t">
      @for (tab of tabs(); track tab.id) {
        <a class="au-tab" [routerLink]="tab.path" routerLinkActive="is-active" ariaCurrentWhenActive="page"
          [routerLinkActiveOptions]="{ paths: 'exact', queryParams: 'ignored', matrixParams: 'ignored', fragment: 'ignored' }">{{ tab.label | t }}</a>
      }
    </nav>
  `,
})
export class SocialNavComponent {
  private readonly context = inject(AppContextService);
  /** Tabs this person may open: prompts need prompts.manage and results analytics.read. */
  readonly tabs = computed(() => {
    const permissions = this.context.permissions();
    return SOCIAL_TABS.filter((tab) => !('permissions' in tab) || tab.permissions.some((permission) => permissions.includes(permission)));
  });
}
