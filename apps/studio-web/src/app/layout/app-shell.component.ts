import { CommonModule, isPlatformBrowser } from '@angular/common';
import { Component, ElementRef, HostListener, OnDestroy, OnInit, PLATFORM_ID, ViewChild, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRouteSnapshot, NavigationEnd, Router, RouterLink, RouterOutlet, type UrlTree } from '@angular/router';
import { Observable, Subscription, catchError, filter, map, of, shareReplay, startWith } from 'rxjs';
import { AdminApiService } from '../services/admin-api.service';
import { AppContextService } from '../services/app-context.service';
import { SeoService } from '../services/seo.service';
import { ThemeService } from '../services/theme.service';
import { StudioApiService } from '../services/studio-api.service';
import { SseService } from '../services/sse.service';
import { CopilotService } from '../services/copilot.service';
import { StudioI18nService, TPipe } from '../services/studio-i18n.service';
import { AppIconComponent } from '../components/ui/app-icon.component';
import { AppPopoverComponent } from '../components/ui/app-popover.component';
import { CopilotPanelComponent } from '../components/copilot/copilot-panel.component';
import { CommandPaletteComponent } from './command-palette.component';
import { STUDIO_NAV, activeNavItem, adminItems, canSeeNavItem, sectionFor, type StudioNavGroup, type StudioNavItem } from './studio-nav';
import type { StudioNotification, StudioSession, StudioSite } from '../models/studio.models';

const COLLAPSE_KEY = 'auctorio.studio.sidebar.collapsed';
const COPILOT_KEY = 'auctorio.studio.copilot.open';
const ROLE_LABEL: Record<string, string> = { admin: 'Administrador', editor: 'Editor', viewer: 'Lector' };

/**
 * Studio frame: one header (brand, site, areas, search, actions), a contextual
 * left sidebar when the area has more than one tool (a drawer on phones that
 * also carries the areas) and the assistant as a right-hand panel on demand.
 * Team and system tools live in a separate administration mode.
 */
@Component({
  selector: 'app-app-shell',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, RouterOutlet, AppIconComponent, AppPopoverComponent, CopilotPanelComponent, CommandPaletteComponent, TPipe],
  template: `
    <div
      class="au-app au-shell"
      [class.au-shell--workspace]="workspaceArea()"
      [class.au-shell--profile-reference]="usesAdvancedReference()"
      [class.au-shell--admin]="adminMode()"
      [class.au-shell--solo]="solo()"
      *ngIf="!loading; else bootState"
      [class.is-collapsed]="collapsed()"
      [class.has-copilot]="copilot.open()"
      [class.is-drawer-open]="drawerOpen()"
    >
      <a class="au-skip" href="#studio-main">{{ 'Saltar al contenido' | t }}</a>

      <ng-template #siteMark let-site>
        <span class="au-top__site-mark" aria-hidden="true">
          @let logo = siteLogo(site) | async;
          @if (logo && !failedSiteLogos().has(logo)) {
            <img [src]="logo" alt="" width="20" height="20" (error)="hideSiteLogo(logo)" />
          } @else {
            {{ initialsOf(site?.name ?? 'Todos los sitios') }}
          }
        </span>
      </ng-template>

      <header class="au-top">
        @if (isPhone() || !solo()) {
          <button
            #navToggle
            class="au-icon-button au-top__toggle"
            type="button"
            (click)="toggleNav()"
            [attr.aria-expanded]="isPhone() ? drawerOpen() : !collapsed()"
            aria-controls="studio-sidebar"
            [attr.aria-label]="(isPhone() ? 'Abrir navegación' : collapsed() ? 'Mostrar barra lateral' : 'Ocultar barra lateral') | t"
            [title]="(isPhone() ? 'Abrir navegación' : collapsed() ? 'Mostrar barra lateral' : 'Ocultar barra lateral') | t"
          >
            <app-icon [name]="isPhone() ? 'menu' : 'panel-left'"></app-icon>
          </button>
        }

        <a class="au-top__brand" routerLink="/studio/overview" [attr.aria-label]="'Auctorio, resumen' | t">
          <img src="/logo.svg" alt="" width="24" height="24" />
          <span>Auctorio</span>
        </a>

        <button
          class="au-top__site"
          type="button"
          #siteTrigger
          (click)="siteMenu.toggle(siteTrigger)"
          [attr.aria-expanded]="siteMenu.isOpen()"
          aria-haspopup="menu"
          [attr.aria-label]="'Sitio: {name}. Cambiar de sitio' | t: { name: activeSiteName }"
        >
          <ng-container *ngTemplateOutlet="siteMark; context: { $implicit: activeSite }"></ng-container>
          <span class="au-top__site-name">{{ activeSiteName }}</span>
          <app-icon name="chevron-down"></app-icon>
        </button>
        <app-popover #siteMenu>
          <div class="au-menu" role="menu">
            <div class="au-menu__label">{{ session?.user?.displayName }} · {{ roleLabel(session?.role) }}</div>
            <button
              class="au-menu__item"
              type="button"
              role="menuitemradio"
              *ngFor="let site of sites"
              [attr.aria-checked]="site.id === activeSiteId"
              [class.is-active]="site.id === activeSiteId"
              (click)="selectSite(site.id, siteMenu)"
            >
              @if (siteMenu.isOpen()) { <ng-container *ngTemplateOutlet="siteMark; context: { $implicit: site }"></ng-container> }
              {{ site.name }}
              <span class="au-menu__meta">{{ roleLabel(site.role) }}</span>
            </button>
            <div class="au-menu__sep"></div>
            <a class="au-menu__item" role="menuitem" routerLink="/studio/connections/wizard" (click)="siteMenu.hide()">
              <app-icon name="plus"></app-icon>
              {{ 'Añadir sitio' | t }}
            </a>
            <a class="au-menu__item" role="menuitem" routerLink="/studio/settings/sites" (click)="siteMenu.hide()">
              <app-icon name="settings"></app-icon>
              {{ 'Gestionar sitios' | t }}
            </a>
          </div>
        </app-popover>

        <nav class="au-areas" [attr.aria-label]="'Áreas' | t">
          @if (adminMode()) {
            <span class="au-areas__mode">{{ 'Administración' | t }}</span>
            <a class="au-areas__item au-areas__back" routerLink="/studio/overview">
              <app-icon name="chevron-left"></app-icon>
              <span>{{ 'Volver a Studio' | t }}</span>
            </a>
          } @else {
            <ul class="au-areas__list" #areaList>
              <li *ngFor="let area of areas">
                <a
                  class="au-areas__item"
                  [routerLink]="area.items[0].path"
                  [class.is-active]="area.id === activeArea().id"
                  [attr.aria-current]="area.id === activeArea().id ? 'page' : null"
                >
                  <span>{{ area.label | t }}</span>
                </a>
              </li>
              <li
                class="au-areas__ink"
                aria-hidden="true"
                [class.is-visible]="!!ink()"
                [class.is-moving]="inkMoves"
                [style.transform]="ink() ? 'translateX(' + ink()!.x + 'px) scaleX(' + ink()!.w + ')' : null"
              ></li>
            </ul>
          }
        </nav>

        <button class="au-top__search" type="button" (click)="openPalette()" [attr.aria-label]="'Buscar e ir a ({key})' | t: { key: shortcut }">
          <app-icon name="search"></app-icon>
          <span>{{ 'Buscar' | t }}</span>
          <kbd class="au-kbd">{{ shortcut }}</kbd>
        </button>

        <div class="au-top__actions">
          <button
            #copilotLauncher
            class="au-icon-button"
            type="button"
            [class.is-active]="copilot.open()"
            (click)="toggleCopilot()"
            aria-controls="studio-copilot"
            [attr.aria-expanded]="copilot.open()"
            [attr.aria-label]="'Asistente ({key})' | t: { key: copilotShortcut }"
            [title]="'Asistente ({key})' | t: { key: copilotShortcut }"
          >
            <app-icon name="message"></app-icon>
          </button>
          <a
            class="au-icon-button au-top__jobs"
            routerLink="/studio/activity"
            [attr.aria-label]="jobsLabel"
            [title]="jobsLabel"
          >
            <app-icon name="activity"></app-icon>
            <span class="au-top__count" *ngIf="activeJobs > 0" aria-hidden="true">{{ activeJobs > 99 ? '99+' : activeJobs }}</span>
            <span class="au-top__flag" *ngIf="failedJobs > 0 && activeJobs === 0" aria-hidden="true"></span>
          </a>
          <button
            class="au-icon-button au-top__jobs"
            type="button"
            #bellTrigger
            (click)="refreshNotificationSummary(); bellMenu.toggle(bellTrigger)"
            [attr.aria-expanded]="bellMenu.isOpen()"
            aria-haspopup="menu"
            [attr.aria-label]="unreadCount ? ('Notificaciones, {n} sin leer' | t: { n: unreadCount }) : ('Notificaciones' | t)"
            [title]="'Notificaciones' | t"
          >
            <app-icon name="bell"></app-icon>
            <span class="au-top__count" *ngIf="unreadCount > 0" aria-hidden="true">{{ unreadCount > 99 ? '99+' : unreadCount }}</span>
          </button>
          <app-popover #bellMenu>
            <div class="au-menu au-menu--wide" [attr.aria-label]="'Vista previa de notificaciones' | t">
              <div class="au-menu__label au-menu__label--split">
                {{ 'Notificaciones' | t }}
                <a class="au-link au-link--sm" routerLink="/studio/notifications" (click)="bellMenu.hide()">{{ 'Ver todas' | t }}</a>
              </div>
              <button
                class="au-menu__item"
                type="button"
                *ngFor="let item of notificationPreview"
                [class.au-menu__item--unread]="!item.readAt"
                [routerLink]="notificationPath(item)"
                [queryParams]="notificationQuery(item)"
                (click)="openNotification(item, bellMenu)"
              >
                <span class="au-menu__item-text">
                  <span class="au-menu__item-title">{{ item.title }}</span>
                  <span class="au-menu__item-meta">{{ item.createdAt | date: 'short' : undefined : i18n.lang() }}</span>
                </span>
              </button>
              <div class="au-menu__empty" *ngIf="notificationPreview.length === 0">{{ 'Aún no hay notificaciones' | t }}</div>
            </div>
          </app-popover>

          @if (!adminMode()) {
            <a
              class="au-icon-button au-top__settings"
              [routerLink]="settingsArea.items[0].path"
              [class.is-active]="activeArea().id === 'settings'"
              [attr.aria-current]="activeArea().id === 'settings' ? 'page' : null"
              [attr.aria-label]="settingsArea.label | t"
              [title]="settingsArea.label | t"
            >
              <app-icon name="settings"></app-icon>
            </a>
            @if (canCreate) {
              <a class="au-btn au-btn--primary au-top__new" routerLink="/studio/content/new">
                <app-icon name="plus"></app-icon>
                <span class="au-top__new-label">{{ 'Nuevo artículo' | t }}</span>
              </a>
            }
          }

          <div class="au-user" *ngIf="session">
            <button
              class="au-user__btn"
              type="button"
              #userTrigger
              (click)="userMenu.toggle(userTrigger)"
              [attr.aria-expanded]="userMenu.isOpen()"
              aria-haspopup="menu"
              [attr.aria-label]="'Cuenta: {name}' | t: { name: session.user.displayName }"
            >
              <span class="au-avatar">{{ initials }}</span>
            </button>
            <app-popover #userMenu>
              <div class="au-menu">
                <div class="au-menu__label au-truncate">{{ session.user.displayName }} · {{ roleLabel(session.role) }}</div>
                <div class="au-menu__label au-menu__label--plain au-truncate">{{ session.user.email }}</div>
                <a class="au-menu__item" routerLink="/studio/profile" (click)="userMenu.hide()"><app-icon name="user"></app-icon>{{ 'Perfil' | t }}</a>
                @if (adminEntry && !adminMode()) {
                  <a class="au-menu__item" [routerLink]="adminEntry.path" (click)="userMenu.hide()"><app-icon name="lock"></app-icon>{{ 'Administración' | t }}</a>
                }
                <button class="au-menu__item" type="button" (click)="cycleTheme()">
                  <app-icon [name]="themeIcon"></app-icon>
                  {{ 'Apariencia' | t }}
                  <span class="au-menu__meta">{{ themeLabel | t }}</span>
                </button>
                <button class="au-menu__item" type="button" (click)="i18n.toggle()" [attr.lang]="i18n.lang() === 'es' ? 'en' : 'es'">
                  <app-icon name="globe"></app-icon>
                  {{ i18n.lang() === 'es' ? 'Switch to English' : 'Cambiar a español' }}
                </button>
                <div class="au-menu__sep"></div>
                <button class="au-menu__item is-danger" type="button" (click)="logout()"><app-icon name="logout"></app-icon>{{ 'Cerrar sesión' | t }}</button>
              </div>
            </app-popover>
          </div>
        </div>
      </header>

      <!-- Contextual sidebar: the area's tools (on phones, the areas first) -->
      <aside id="studio-sidebar" class="au-sb" [attr.aria-label]="'Barra lateral' | t" (keydown)="onSidebarKey($event)">
        @if (isPhone()) {
          <nav class="au-sb__areas" [attr.aria-label]="'Áreas' | t">
            <ul class="au-sb__list">
              @for (area of phoneAreas; track area.id) {
                <li>
                  <a class="au-sb__item" [routerLink]="area.items[0].path" [class.is-current]="area.id === activeArea().id" [attr.aria-current]="area.id === activeArea().id ? 'page' : null">
                    <app-icon [name]="area.icon"></app-icon>
                    <span class="au-sb__label">{{ area.label | t }}</span>
                  </a>
                </li>
              }
            </ul>
          </nav>
        }
        @if (sidebarItems().length > 1 || isPhone()) {
          <nav class="au-sb__nav" [attr.aria-label]="'Herramientas de {area}' | t: { area: (activeArea().label | t) }">
            <p class="au-sb__heading">{{ activeArea().label | t }}</p>
            <ul class="au-sb__list">
              <li *ngFor="let item of sidebarItems(); let first = first; let index = index">
                <p class="au-sb__heading au-sb__heading--sub" *ngIf="item.heading && (workspaceArea() || !first) && item.heading !== sidebarItems()[index - 1]?.heading">{{ item.heading | t }}</p>
                <a class="au-sb__item" [routerLink]="toolLink(item)" [class.is-active]="activePath() === item.path || activeToolPath() === item.path" [attr.aria-current]="activePath() === item.path || activeToolPath() === item.path ? 'page' : null" [attr.title]="item.hint ? (item.hint | t) : null">
                  <app-icon [name]="item.icon"></app-icon>
                  <span class="au-sb__label">{{ item.label | t }}</span>
                </a>
                @if (item.sections && activePath() === item.path) {
                  <ul class="au-sb__sub" [attr.aria-label]="'Secciones de {page}' | t: { page: (item.label | t) }">
                    @for (section of item.sections; track section.id) {
                      <li>
                        <a class="au-sb__item au-sb__item--sub" [routerLink]="section.path ?? item.path"
                          [queryParams]="section.path ? null : section.queryParam === 'view' ? { view: section.id, post: null } : { tab: section.id }"
                          [queryParamsHandling]="section.queryParam === 'view' ? 'merge' : 'replace'"
                          [class.is-active]="activeSection() === section.id" [attr.aria-current]="activeSection() === section.id ? 'location' : null">
                          <span class="au-sb__label">{{ section.label | t }}</span>
                        </a>
                      </li>
                    }
                  </ul>
                }
              </li>
            </ul>
          </nav>
        }

        <div class="au-sb__foot">
          @if (activeArea().id === 'advanced' || activeArea().id === 'settings') {
            <a class="au-sb__item workspace-area-link" [routerLink]="activeArea().id === 'advanced' ? '/studio/connections' : workspaceSibling.items[0].path">
              <app-icon [name]="workspaceSibling.icon"></app-icon>
              <span class="au-sb__label">{{ (activeArea().id === 'advanced' ? 'Configuración y permisos' : workspaceSibling.label) | t }}</span>
            </a>
          }
          @if (adminMode() && canViewWorkspaceAudit) {
            <a class="au-sb__item workspace-footer-link" routerLink="/studio/operations" [queryParams]="{ tab: 'audit' }">
              <app-icon name="history"></app-icon><span class="au-sb__label">{{ 'Auditoría' | t }}</span>
            </a>
          }
          @if (activeArea().id === 'advanced' || adminMode()) {
            <a class="au-sb__item workspace-footer-link" routerLink="/studio/overview">
              <app-icon name="overview"></app-icon><span class="au-sb__label">{{ 'Volver al resumen' | t }}</span>
            </a>
          }
        </div>
      </aside>

      @if (drawerOpen()) {
        <div class="au-backdrop" (click)="closeDrawer()"></div>
      }

      <main id="studio-main" class="au-main" tabindex="-1">
        <div class="au-content">
          @if (workspaceArea()) {
            <nav class="workspace-mobile-nav" [attr.aria-label]="'Navegación de {area}' | t: { area: (activeArea().label | t) }">
              <select class="au-select" [attr.aria-label]="'Herramienta de {area}' | t: { area: (activeArea().label | t) }" [ngModel]="activePath()"
                (ngModelChange)="navigateWorkspaceTool($event)">
                @if (!activePath()) { <option value="" disabled>{{ 'Elige una herramienta' | t }}</option> }
                @for (item of sidebarItems(); track item.path) {
                  <option [value]="item.path">{{ item.label | t }}</option>
                }
              </select>
              @if (activeSections(); as sections) {
                @if (usesAdvancedReference()) {
                  <div class="profile-section-pills" role="group" [attr.aria-label]="'Opciones de {page}' | t: { page: workspaceToolTitle }">
                    @for (section of sections; track section.id) {
                      <a [routerLink]="activePath()" [queryParams]="{ tab: section.id }"
                        [attr.aria-current]="activeSection() === section.id ? 'location' : null">{{ section.label | t }}</a>
                    }
                  </div>
                } @else {
                  <select class="au-select" [attr.aria-label]="'Sección de la página' | t" [ngModel]="activeSection()"
                    (ngModelChange)="navigateWorkspaceSection($event)">
                    @if (!activeSection()) { <option value="" disabled>{{ 'Elige una sección' | t }}</option> }
                    @for (section of sections; track section.id) {
                      <option [value]="section.id">{{ section.label | t }}</option>
                    }
                  </select>
                }
              }
            </nav>
            <div class="workspace-location">
              <a class="workspace-location__root" routerLink="/studio/overview">Auctorio</a> <span aria-hidden="true">/</span>
              {{ activeArea().label | t }} <span aria-hidden="true">/</span>
              <strong>{{ workspaceToolTitle | t }}</strong>
            </div>
          }
          @if (collapsed() && !isPhone() && activeSections(); as sections) {
            <nav class="au-sectionbar" [attr.aria-label]="'Secciones de la página' | t">
              @for (section of sections; track section.id) {
                <a [routerLink]="section.path ?? activePath()"
                  [queryParams]="section.path ? null : section.queryParam === 'view' ? { view: section.id, post: null } : { tab: section.id }"
                  [queryParamsHandling]="section.queryParam === 'view' ? 'merge' : 'replace'"
                  [class.is-active]="activeSection() === section.id" [attr.aria-current]="activeSection() === section.id ? 'location' : null">{{ section.label | t }}</a>
              }
            </nav>
          }
          @for (siteKey of [outletSiteKey()]; track siteKey) {
            <router-outlet (activate)="revealActiveArea()"></router-outlet>
          }
        </div>
      </main>

      @if (copilot.open()) {
        <!-- The panel is the labelled region; a second landmark here would announce the assistant twice. -->
        <div id="studio-copilot" class="au-copilot">
          <app-copilot-panel #panel (closed)="toggleCopilot(false)"></app-copilot-panel>
        </div>
        <div class="au-backdrop au-backdrop--copilot" (click)="toggleCopilot(false)"></div>
      }

      @if (paletteOpen()) {
        <app-command-palette #palette (closed)="closePalette()"></app-command-palette>
      }
    </div>

    <ng-template #bootState>
      <div class="au-app au-boot">
        <span class="au-spinner" [attr.aria-label]="'Cargando' | t"></span>
      </div>
    </ng-template>
  `,
})
export class AppShellComponent implements OnInit, OnDestroy {
  private readonly router = inject(Router);
  private readonly seo = inject(SeoService);
  private readonly appContext = inject(AppContextService);
  private readonly adminApi = inject(AdminApiService);
  private readonly themeService = inject(ThemeService);
  private readonly api = inject(StudioApiService);
  private readonly sse = inject(SseService);
  private readonly platformId = inject(PLATFORM_ID);
  readonly copilot = inject(CopilotService);
  readonly i18n = inject(StudioI18nService);

  /** Text areas in the header; settings is the gear beside them. */
  readonly areas = STUDIO_NAV.filter((area) => !area.hidden && area.id !== 'settings');
  readonly settingsArea = STUDIO_NAV.find((area) => area.id === 'settings')!;
  readonly phoneAreas = STUDIO_NAV.filter((area) => !area.hidden);

  @ViewChild('navToggle') private navToggle?: ElementRef<HTMLButtonElement>;
  @ViewChild('copilotLauncher') private copilotLauncher?: ElementRef<HTMLButtonElement>;
  @ViewChild('panel') private panel?: CopilotPanelComponent;
  @ViewChild('areaList') private set areaListRef(ref: ElementRef<HTMLElement> | undefined) {
    this.inkObserver?.disconnect();
    this.areaList = ref;
    if (ref && isPlatformBrowser(this.platformId)) {
      this.inkObserver = new ResizeObserver(() => this.positionInk());
      this.inkObserver.observe(ref.nativeElement);
    }
  }
  @ViewChild('palette') private set paletteRef(palette: CommandPaletteComponent | undefined) {
    if (!palette) return;
    const t = (source: string, params?: Record<string, string>) => this.i18n.t(source, params);
    palette.actions.set([
      { id: 'copilot', label: t('Abrir asistente'), group: t('Acción'), icon: 'message', run: () => this.toggleCopilot(true) },
      { id: 'new-content', label: t('Nuevo artículo'), group: t('Acción'), icon: 'plus', run: () => void this.router.navigateByUrl('/studio/content/new') },
      { id: 'connect', label: t('Conectar un sitio o una cuenta'), group: t('Acción'), icon: 'plug', run: () => void this.router.navigateByUrl('/studio/connections/wizard') },
      { id: 'theme', label: t('Cambiar apariencia'), group: t('Acción'), icon: 'sun', run: () => this.cycleTheme() },
      { id: 'lang', label: this.i18n.lang() === 'es' ? 'Switch to English' : 'Cambiar a español', group: t('Acción'), icon: 'globe', run: () => this.i18n.toggle() },
      ...(this.adminEntry ? [{ id: 'admin', label: t('Administración'), group: t('Acción'), icon: 'lock' as const, run: () => void this.router.navigateByUrl(this.adminEntry!.path) }] : []),
      ...this.sites.map((site) => ({ id: 'site-' + site.id, label: t('Cambiar a {name}', { name: site.name }), group: t('Sitio'), icon: 'globe' as const, run: () => void this.selectSite(site.id) })),
    ]);
    palette.focus();
  }

  private subscription: Subscription | null = null;
  private sseUnsubscribe: (() => void) | null = null;
  private sseSubscription: Subscription | null = null;
  private notificationTimer: ReturnType<typeof setTimeout> | null = null;
  private notificationFallbackTimer: ReturnType<typeof setInterval> | null = null;
  private phoneQuery: MediaQueryList | null = null;
  private paletteReturnFocus: HTMLElement | null = null;
  private areaList?: ElementRef<HTMLElement>;
  private inkObserver?: ResizeObserver;

  session: StudioSession | null = null;
  isPlatformAdmin = false;
  sidebarItems = () => this.activeArea().items.filter((item) => item.sidebar !== false && canSeeNavItem(item, this.appContext.permissions(), this.isPlatformAdmin));
  get sites(): StudioSite[] {
    return this.appContext.sites();
  }
  get activeSiteId(): string | null {
    return this.appContext.session()?.activeSiteId ?? null;
  }
  loading = true;
  unreadCount = 0;
  notificationPreview: StudioNotification[] = [];
  activeJobs = 0;
  failedJobs = 0;

  readonly collapsed = signal(false);
  readonly drawerOpen = signal(false);
  readonly isPhone = signal(false);
  readonly paletteOpen = signal(false);
  readonly location = signal<{ group: string; title: string }>({ group: 'Studio', title: 'Resumen' });
  /** Area of the current route; routes outside the nav keep the last one. */
  readonly activeArea = signal<StudioNavGroup>(STUDIO_NAV[0]);
  readonly workspaceArea = () => ['advanced', 'settings', 'admin'].includes(this.activeArea().id);
  readonly adminMode = () => this.activeArea().id === 'admin';
  /** One tool in the area (Calendario, Resultados): no sidebar, the page takes the width. */
  readonly solo = () => !this.isPhone() && this.sidebarItems().length <= 1;
  /** Underline under the active area: x offset and width in px, moved with a transform. */
  readonly ink = signal<{ x: number; w: number } | null>(null);
  inkMoves = false;
  /** Nav path of the current page and its open section, for the sidebar's section list. */
  readonly activePath = signal('');
  readonly activeToolPath = signal('');
  // These settings pages own site switching so the shell does not discard their forms.
  readonly outletSiteKey = () => ['/studio/settings/writing', '/studio/automation'].includes(this.activePath()) ? null : this.activeSiteId;
  get canViewWorkspaceAudit(): boolean {
    return this.appContext.permissions().includes('workspace.manage');
  }

  /** First administration page this person may open; none means no administration mode. */
  get adminEntry(): StudioNavItem | undefined {
    return adminItems(this.appContext.permissions(), this.isPlatformAdmin)[0];
  }

  /** Readers see and comment; creating content is for editors and admins. */
  get canCreate(): boolean {
    return this.appContext.role() !== 'viewer';
  }

  get workspaceToolTitle(): string {
    const label = activeNavItem(this.activePath())?.item.label;
    return label ? this.i18n.t(label) : this.location().title;
  }

  get workspaceSibling(): StudioNavGroup {
    return STUDIO_NAV.find((area) => area.id === (this.activeArea().id === 'settings' ? 'advanced' : 'settings'))!;
  }

  roleLabel(role: string | null | undefined): string {
    return role ? this.i18n.t(ROLE_LABEL[role] ?? role) : '';
  }

  toolLink(item: StudioNavItem): UrlTree {
    const first = this.workspaceArea() ? item.sections?.[0] : undefined;
    return this.router.createUrlTree([first?.path ?? item.path], {
      queryParams: first && !first.path ? { tab: first.id } : undefined,
    });
  }

  navigateWorkspaceTool(path: string): void {
    const item = this.sidebarItems().find((entry) => entry.path === path);
    if (item) void this.router.navigateByUrl(this.toolLink(item));
  }

  navigateWorkspaceSection(id: string): void {
    const section = this.activeSections()?.find((entry) => entry.id === id);
    if (!section) return;
    if (section.path) {
      void this.router.navigateByUrl(section.path);
      return;
    }
    void this.router.navigate([this.activePath()], section.queryParam === 'view'
      ? { queryParams: { view: id, post: null }, queryParamsHandling: 'merge' }
      : { queryParams: { tab: id } });
  }

  readonly activeSection = signal('');
  usesAdvancedReference = () => this.activeArea().id === 'advanced';
  activeSections = () => this.sidebarItems().find((item) => item.path === this.activePath())?.sections ?? null;

  readonly shortcut = this.isMac() ? '⌘K' : 'Ctrl K';
  readonly copilotShortcut = this.isMac() ? '⌘J' : 'Ctrl J';

  get activeSite(): StudioSite | null {
    return this.appContext.activeSite();
  }

  get activeSiteName(): string {
    return this.activeSite?.name ?? this.i18n.t('Todos los sitios');
  }

  get initials(): string {
    const label = this.session?.user.displayName?.trim() || this.session?.user.email || 'AU';
    return this.initialsOf(label) || 'AU';
  }

  get jobsLabel(): string {
    if (this.activeJobs) return this.i18n.t('Trabajos en segundo plano, {n} en curso', { n: this.activeJobs });
    if (this.failedJobs) return this.i18n.t('Trabajos en segundo plano, {n} fallidos', { n: this.failedJobs });
    return this.i18n.t('Trabajos en segundo plano');
  }

  get themeIcon(): 'sun' | 'moon' | 'monitor' {
    const preference = this.themeService.preference();
    return preference === 'light' ? 'sun' : preference === 'dark' ? 'moon' : 'monitor';
  }

  get themeLabel(): string {
    const preference = this.themeService.preference();
    return preference === 'light' ? 'Claro' : preference === 'dark' ? 'Oscuro' : 'Sistema';
  }

  ngOnInit(): void {
    this.restoreLayout();
    this.subscription = this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        startWith(null),
      )
      .subscribe(() => {
        this.drawerOpen.set(false);
        this.location.set(this.resolveLocation());
        const url = this.router.url.split(/[?#]/)[0];
        const match = activeNavItem(url);
        if (match) this.activeArea.set(match.group);
        const routedSection = match?.item.sections?.find((section) => section.path === url);
        const toolPath = url === '/studio/settings/social' ? '/studio/connections' : (match?.item.path ?? '');
        this.activeToolPath.set(toolPath);
        this.activePath.set(routedSection || url === toolPath || url === '/studio/settings/social' ? toolPath : '');
        const params = this.router.parseUrl(this.router.url).queryParamMap;
        this.activeSection.set(routedSection?.id ?? (toolPath ? sectionFor(toolPath, params.get('tab'), params.get('view')) : ''));
        this.positionInk();
      });

    void this.bootstrap();
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
    this.sseUnsubscribe?.();
    this.sseSubscription?.unsubscribe();
    this.inkObserver?.disconnect();
    if (this.notificationTimer) clearTimeout(this.notificationTimer);
    if (this.notificationFallbackTimer) clearInterval(this.notificationFallbackTimer);
    this.phoneQuery?.removeEventListener('change', this.onPhoneChange);
  }

  // ── Layout state ──────────────────────────────────────────────────────

  private restoreLayout(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const stored = localStorage.getItem(COLLAPSE_KEY);
    this.collapsed.set(stored === '1');
    this.phoneQuery = window.matchMedia('(max-width: 860px)');
    this.isPhone.set(this.phoneQuery.matches);
    this.phoneQuery.addEventListener('change', this.onPhoneChange);
    // The assistant opens only when the person left it open; it never takes the width by default.
    if (localStorage.getItem(COPILOT_KEY) === '1' && !this.isPhone()) {
      this.copilot.toggle(true);
    }
  }

  private readonly onPhoneChange = (event: MediaQueryListEvent) => {
    this.isPhone.set(event.matches);
    this.drawerOpen.set(false);
  };

  /** Measures the active area label after the view settles; the first placement does not slide in from the left. */
  private positionInk(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    requestAnimationFrame(() => {
      const label = this.areaList?.nativeElement.querySelector<HTMLElement>('.au-areas__item.is-active span');
      const next = label ? { x: label.offsetLeft, w: label.offsetWidth } : null;
      const current = this.ink();
      if (current?.x === next?.x && current?.w === next?.w) return;
      this.inkMoves = !!current && !!next;
      this.ink.set(next);
    });
  }

  toggleNav(): void {
    if (this.isPhone()) {
      this.drawerOpen.set(!this.drawerOpen());
      if (this.drawerOpen()) setTimeout(() => (document.querySelector('#studio-sidebar .au-sb__item') as HTMLElement | null)?.focus());
      return;
    }
    this.collapsed.set(!this.collapsed());
    localStorage.setItem(COLLAPSE_KEY, this.collapsed() ? '1' : '0');
  }

  /** Keeps the current area in view when the header row scrolls sideways on narrow screens. */
  // Runs on page activation: the shell view can be rebuilt after boot, which drops an earlier scroll.
  revealActiveArea(): void {
    if (isPlatformBrowser(this.platformId)) setTimeout(() => document.querySelector('.au-areas__item.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }

  closeDrawer(): void {
    this.drawerOpen.set(false);
    this.navToggle?.nativeElement.focus();
  }

  toggleCopilot(force?: boolean): void {
    const wasOpen = this.copilot.open();
    this.copilot.toggle(force);
    if (isPlatformBrowser(this.platformId)) localStorage.setItem(COPILOT_KEY, this.copilot.open() ? '1' : '0');
    if (this.copilot.open() && !wasOpen) setTimeout(() => this.panel?.focusInput());
    if (!this.copilot.open() && wasOpen) setTimeout(() => this.copilotLauncher?.nativeElement.focus());
  }

  openPalette(): void {
    this.paletteReturnFocus = document.activeElement as HTMLElement | null;
    this.paletteOpen.set(true);
  }

  closePalette(): void {
    this.paletteOpen.set(false);
    this.paletteReturnFocus?.focus();
  }

  @HostListener('document:keydown', ['$event'])
  onGlobalKey(event: KeyboardEvent): void {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (this.paletteOpen()) this.closePalette();
      else this.openPalette();
    } else if (mod && event.key.toLowerCase() === 'j') {
      event.preventDefault();
      this.toggleCopilot();
    } else if (event.key === 'Escape' && !this.paletteOpen()) {
      if (this.drawerOpen()) this.closeDrawer();
      else if (this.copilot.open() && document.activeElement?.closest('#studio-copilot')) this.toggleCopilot(false);
    }
  }

  /** Arrow keys move between sidebar entries; Home/End jump to the ends. */
  onSidebarKey(event: KeyboardEvent): void {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(document.querySelectorAll<HTMLElement>('#studio-sidebar nav .au-sb__item')).filter((el) => el.offsetParent !== null);
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    event.preventDefault();
    const next =
      event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  private resolveLocation(): { group: string; title: string } {
    let snapshot: ActivatedRouteSnapshot | null = this.router.routerState.snapshot.root;
    let title: string | undefined;
    while (snapshot) {
      title = (snapshot.data?.['studioMeta'] as { title?: string } | undefined)?.title ?? title;
      snapshot = snapshot.firstChild;
    }
    const url = this.router.url.split(/[?#]/)[0];
    const match = activeNavItem(url);
    return { group: match?.group.label ?? 'Studio', title: match?.item.label ? this.i18n.t(match.item.label) : (title ?? 'Studio') };
  }

  private isMac(): boolean {
    return isPlatformBrowser(this.platformId) && /Mac|iPhone|iPad/.test(navigator.platform);
  }

  // ── Live counters ─────────────────────────────────────────────────────

  private watchLiveUpdates(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.sseUnsubscribe = this.sse.subscribe((event) => {
      if (event.type === 'notification.created' || event.type === 'notification.read') {
        this.refreshNotificationSummary();
      }
      if (event.type.startsWith('operation.') || event.type.startsWith('job.')) {
        this.refreshJobs();
      }
    });
    this.sseSubscription = this.sse.connection$.subscribe();
    this.refreshNotificationSummary();
    this.refreshJobs();
    // Fallback heartbeat keeps the counters accurate even when SSE is unavailable.
    this.notificationFallbackTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        this.refreshNotificationSummary();
        this.refreshJobs();
      }
    }, 45_000);
  }

  private refreshJobs(): void {
    this.api.listOperations({ page: 1, pageSize: 1 }).subscribe({
      next: (response) => {
        const counts = response.counts ?? {};
        this.activeJobs = (counts['running'] ?? 0) + (counts['queued'] ?? 0) + (counts['retrying'] ?? 0);
        this.failedJobs = counts['failed'] ?? 0;
      },
      error: () => undefined,
    });
  }

  refreshNotificationSummary(): void {
    if (this.notificationTimer) clearTimeout(this.notificationTimer);
    this.notificationTimer = setTimeout(() => {
      this.api.listNotifications({ page: 1, pageSize: 10 }).subscribe({
        next: (response) => {
          this.unreadCount = response.unread;
          this.notificationPreview = response.items;
        },
        error: () => undefined,
      });
    }, 250);
  }

  openNotification(item: StudioNotification, popover: AppPopoverComponent): void {
    popover.hide();
    if (!item.readAt) {
      this.api.markNotificationRead(item.id, true).subscribe({
        next: () => {
          this.unreadCount = Math.max(0, this.unreadCount - 1);
          this.notificationPreview = this.notificationPreview.map((entry) => (entry.id === item.id ? { ...entry, readAt: new Date().toISOString() } : entry));
        },
        error: () => undefined,
      });
    }
  }

  /** Router-safe path for a notification action URL (query string split off). */
  notificationPath(item: StudioNotification): string {
    const raw = item.actionUrl || '/studio/notifications';
    const path = raw.split('?')[0] || '/studio/notifications';
    return path.startsWith('/studio/') ? path : '/studio/notifications';
  }

  /** Query parameters so routerLink never URL-encodes them into the path. */
  notificationQuery(item: StudioNotification): Record<string, string> {
    const raw = item.actionUrl || '';
    const queryIndex = raw.indexOf('?');
    if (queryIndex < 0) return {};
    const params: Record<string, string> = {};
    for (const [key, value] of new URLSearchParams(raw.slice(queryIndex + 1))) {
      params[key] = value;
    }
    return params;
  }

  private readonly siteLogos = new Map<string, Observable<string | null>>();
  readonly failedSiteLogos = signal(new Set<string>());

  siteLogo(site: StudioSite | null): Observable<string | null> | null {
    if (!site) return null;
    let logo = this.siteLogos.get(site.id);
    if (!logo) {
      logo = this.api.getSiteLogo(site.id).pipe(
        map((response) => response.logoUrl),
        catchError(() => of(null)),
        shareReplay(1),
      );
      this.siteLogos.set(site.id, logo);
    }
    return logo;
  }

  hideSiteLogo(logo: string): void {
    this.failedSiteLogos.update((failed) => new Set(failed).add(logo));
  }

  initialsOf(name: string): string {
    return (
      name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? '')
        .join('') || 'AU'
    );
  }

  private async bootstrap(): Promise<void> {
    // The session lives in the browser; a server render shows the boot spinner only.
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      const session = await this.appContext.ensureSession();
      this.session = session;
      this.loading = false;
      this.adminApi.me().subscribe({ next: (r) => (this.isPlatformAdmin = r.isPlatformAdmin), error: () => undefined });
      this.watchLiveUpdates();
      this.seo.update({
        title: 'Auctorio Studio',
        description: this.i18n.t('Espacio editorial'),
        path: '/studio',
        locale: this.i18n.lang(),
        noIndex: true,
      });
      this.i18n.apply();
    } catch {
      void this.router.navigate(['/login'], {
        queryParams: { reason: 'session_expired', returnTo: this.router.url },
      });
    } finally {
      this.dismissBootOverlay();
    }
  }

  private dismissBootOverlay(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    document.body.classList.remove('studio-boot-pending');
    window.dispatchEvent(new Event('auctorio:studio-ready'));
  }

  async selectSite(siteId: string, menu?: AppPopoverComponent): Promise<void> {
    menu?.hide();
    if (siteId === this.activeSiteId) return;
    const session = await this.appContext.switchSite(siteId);
    this.session = session;
  }

  cycleTheme(): void {
    this.themeService.cycle();
  }

  logout(): void {
    void this.appContext.logout().then(() => this.router.navigate(['/login']));
  }
}
