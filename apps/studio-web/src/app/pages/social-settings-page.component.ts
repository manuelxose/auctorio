import { TPipe } from '../services/studio-i18n.service';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SocialSetupGuideComponent } from '../components/social-setup-guide.component';
import { SocialNavComponent } from '../components/social/social-nav.component';
import type { SiteSocialSettings, SocialChannel } from '../models/studio.models';
import { AppContextService } from '../services/app-context.service';
import { StudioApiService } from '../services/studio-api.service';
import { ToastService } from '../services/toast.service';
import { apiErrorMessage } from '../services/api-error';

@Component({
  selector: 'app-social-settings-page',
  standalone: true,
  imports: [TPipe, FormsModule, RouterLink, SocialSetupGuideComponent, SocialNavComponent],
  template: `
    <section class="au-page soc-settings">
    <app-social-nav />
    <header class="au-page__header">
      <div>
      <h2 class="au-page__title">{{ 'Ajustes de redes' | t }}</h2>
      <p class="au-page__subtitle">{{ 'Cuentas, horarios y estilo de las publicaciones de este sitio.' | t }}</p>
      <p class="au-hint">{{ 'El modo de trabajo de cada red ya no se elige aquí.' | t }} <a routerLink="/studio/social/automation">{{ 'Cambiarlo en Automatización' | t }}</a></p>
      <p class="au-hint">{{ 'Los días, la hora, la zona horaria y las categorías se eligen en la estrategia.' | t }} <a routerLink="/studio/social/strategy">{{ 'Ir a Estrategia' | t }}</a></p>
      </div>
    </header>

    <label class="au-field">
      <span>{{ 'Canal de conexión' | t }}</span>
      <select class="au-input" [ngModel]="channel()" (ngModelChange)="channel.set($event)">
        <option value="instagram">{{ 'Instagram' | t }}</option>
        <option value="x">{{ 'X' | t }}</option>
        <option value="facebook">{{ 'Facebook' | t }}</option>
      </select>
    </label>
    <app-social-setup-guide [platform]="channel()" />

    @if (settings(); as s) {
      <section class="au-panel au-panel--padded" aria-labelledby="soc-content">
        <h2 id="soc-content" class="au-panel__title">{{ 'Contenido' | t }}</h2>
        <label class="au-field"><span>{{ 'Estilo de imagen' | t }}</span>
          <select class="au-input" [(ngModel)]="s.imageStyle" name="imageStyle"><option value="photo">{{ 'Foto' | t }}</option><option value="sketch">{{ 'Boceto' | t }}</option></select>
        </label>
        <label class="au-field"><span>{{ 'Fuente' | t }}</span>
          <select class="au-input" [(ngModel)]="s.fontFamily" name="fontFamily"><option value="sans">{{ 'Sans' | t }}</option><option value="serif">{{ 'Serif' | t }}</option><option value="mono">{{ 'Mono' | t }}</option></select>
        </label>
        <label class="au-field"><span>{{ 'Resaltado' | t }}</span>
          <select class="au-input" [(ngModel)]="s.highlightStyle" name="highlightStyle">
            <option value="color">{{ 'Color' | t }}</option><option value="marker">{{ 'Marcador' | t }}</option><option value="underline">{{ 'Subrayado' | t }}</option><option value="none">{{ 'Ninguno' | t }}</option>
          </select>
        </label>
        <label><input type="checkbox" [(ngModel)]="s.useLogo" name="useLogo" /> {{ 'Usar logo en vez del dominio' | t }}</label>
        <label><input type="checkbox" [(ngModel)]="s.showBrandMark" name="showBrandMark" /> {{ 'Marca en cada slide' | t }}</label>
        <div><button type="button" class="au-btn au-btn--primary" [disabled]="saving()" (click)="save()">{{ 'Guardar ajustes' | t }}</button></div>
      </section>

      <section class="au-panel au-panel--padded" aria-labelledby="soc-preview">
        <h2 id="soc-preview" class="au-panel__title">{{ 'Vista previa' | t }}</h2>
        <div class="soc-preview" [attr.data-font]="s.fontFamily" [attr.data-highlight]="s.highlightStyle" [attr.data-style]="s.imageStyle">
          <figure class="soc-slide" [attr.aria-label]="'Primer slide' | t">
            <p class="soc-slide__title">5 <mark>{{ 'claves' | t }}</mark> {{ 'del artículo' | t }}</p>
            @if (s.showBrandMark) { <span class="soc-slide__brand">{{ brand() }}</span> }
          </figure>
          <figure class="soc-slide" [attr.aria-label]="'Último slide' | t">
            <p class="soc-slide__title">{{ 'Lee el artículo' | t }} <mark>{{ 'completo' | t }}</mark></p>
            <span class="soc-slide__brand">{{ s.useLogo ? 'Logo' : brand() }}</span>
          </figure>
        </div>
      </section>
    }
    </section>
  `,
  styles: [`
    .soc-settings { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
    .soc-settings > .au-field, .soc-settings .au-panel .au-field { max-width: 360px; margin: 0 0 12px; }
    .soc-settings .au-panel__title { margin: 0 0 12px; }
    .soc-settings .au-panel label:has(input[type=checkbox]) { display: block; margin-bottom: 8px; }
    .soc-settings .au-panel .au-btn { margin-top: 8px; }
    .soc-preview { flex-wrap: wrap; }
    .soc-preview { display: flex; gap: 12px; }
    .soc-slide { position: relative; width: 160px; height: 200px; margin: 0; padding: 14px; border-radius: 8px; background: var(--au-text); color: var(--au-surface); display: flex; align-items: center; font-family: system-ui, sans-serif; }
    .soc-preview[data-style="sketch"] .soc-slide { background: var(--au-warning-soft); color: var(--au-text); }
    .soc-preview[data-font="serif"] .soc-slide { font-family: Georgia, serif; }
    .soc-preview[data-font="mono"] .soc-slide { font-family: ui-monospace, monospace; }
    .soc-slide__title { font-size: 18px; font-weight: 500; margin: 0; }
    .soc-slide mark { background: none; color: inherit; }
    .soc-preview[data-highlight="color"] mark { color: var(--au-warning); }
    .soc-preview[data-highlight="marker"] mark { background: var(--au-warning); color: var(--au-text); }
    .soc-preview[data-highlight="underline"] mark { text-decoration: underline 3px var(--au-warning); }
    .soc-slide__brand { position: absolute; bottom: 8px; left: 14px; font-size: 11px; opacity: .8; }
  `],
})
export class SocialSettingsPageComponent implements OnInit {
  private readonly api = inject(StudioApiService);
  private readonly appContext = inject(AppContextService);
  private readonly toast = inject(ToastService);

  readonly settings = signal<SiteSocialSettings | null>(null);
  readonly channel = signal<SocialChannel>('instagram');
  readonly saving = signal(false);
  private readonly siteId = computed(() => this.appContext.activeSite()?.id ?? null);
  readonly brand = computed(() => this.appContext.activeSite()?.name || 'tu-sitio.com');

  ngOnInit(): void {
    const siteId = this.siteId();
    if (siteId) this.api.getSocialSettings(siteId).subscribe({ next: (s) => this.settings.set(s), error: () => this.toast.error('No se pudieron cargar los ajustes sociales.') });
  }

  save(): void {
    const s = this.settings();
    const siteId = this.siteId();
    if (!s || !siteId) return;
    // The mode lives in Automatización and the calendar in Estrategia: sending the stored values would overwrite them.
    const { siteId: _siteId, workflow: _workflow, postDays: _days, postTime: _time, timezone: _zone, categories: _categories, ...patch } = s;
    this.saving.set(true);
    this.api.putSocialSettings(siteId, patch).subscribe({
      next: (saved) => { this.settings.set(saved); this.saving.set(false); this.toast.success('Ajustes guardados. Se aplican a los posts nuevos.'); },
      error: (err) => { this.saving.set(false); this.toast.error(apiErrorMessage(err, 'No se pudieron guardar los ajustes.')); },
    });
  }
}